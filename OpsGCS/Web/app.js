/* OpsGCS operator UI. Mission Planner pushes state over the WebView2 bridge; this page only
   renders it and sends requests back. Without the bridge (opened in a normal browser) it runs
   on built-in demo data so the layout can be reviewed. */
(function () {
  'use strict';
  var listeners = {};   // host message listeners (Ops.on); declared first so any section can register
  var bridge = window.chrome && window.chrome.webview;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var LV = ['unknown', 'ok', 'caution', 'warning'];
  var S = { st: null, follow: true, fitted: false, missionVer: -1, vsVer: -1, wxVer: -1, portsSig: '', userPicked: false };

  var screenHooks = [];
  function store(key, val) {
    try { if (val === undefined) return window.localStorage.getItem(key); window.localStorage.setItem(key, val); } catch (e) { /* storage unavailable */ }
    return null;
  }

  // ---------------------------------------------------------------- a new start of the program (17 Dec)
  // The host puts one id per start in the address. On a new one every tab opens on its default screen: panels, map
  // tools, the PLAN tab and the survey options of the last session are dropped. What the operator sets in PREFERENCES
  // (units, voice, multi-vehicle, hold), the basemap and symbols, the survey cameras of the vehicles, the SIM set-up and
  // the last PLAN draft (Missions brings it back) stay. A reload of the page alone keeps everything.
  var KEPT = /^opsgcs\.(session|u\.\w+|multi|hold|voice|vlines|trail\.min|basemap|symbols|survey\.cams|sim\.\w+|plan|plan\.last|plan\.los)$/;
  (function () {
    var id = (/[?&]s=([\w-]+)/.exec(location.search) || [])[1];
    if (!id || store('opsgcs.session') === id) return;
    try {
      Object.keys(window.localStorage).forEach(function (k) { if (/^opsgcs\./.test(k) && !KEPT.test(k)) window.localStorage.removeItem(k); });
    } catch (e) { /* storage unavailable */ }
    store('opsgcs.session', id);
  })();

  function send(m) { if (bridge) bridge.postMessage(m); else if (window.OpsDemo) window.OpsDemo.handle(m); }

  // ---------------------------------------------------------------- map
  // leaflet-rotate: the map can turn (vehicle up). Only the orientation button turns it: no rotate control,
  // no Shift+wheel or two-finger rotation, so north up stays north up
  var map = L.map('map', { zoomControl: false, attributionControl: true, worldCopyJump: true, maxZoom: 20,
    rotate: true, bearing: 0, rotateControl: false, shiftKeyRotate: false, touchRotate: false }).setView([37.95, 23.72], 11);
  function bearing() { return map.getBearing ? map.getBearing() : 0; }
  // custom panes: vectors go in the pane that turns with the map, markers in the one that stays level
  function vectorPane(name) { return map.createPane(name, map._rotatePane || undefined); }
  function uprightPane(name) { return map.createPane(name, map._norotatePane || undefined); }
  // The page can load while the host keeps the view hidden (GCS started as Engineer); Leaflet then sizes the
  // map at 0x0 and clicks/centre stay wrong until something calls invalidateSize. Re-measure on every resize/show.
  if (window.ResizeObserver) new ResizeObserver(function () { map.invalidateSize(); }).observe(document.getElementById('map'));
  map.attributionControl.setPrefix('');

  // Basemaps: Mission Planner serves every tile (and caches it), so the page only names the source.
  // Three basemaps: one imagery, one topographic, and the offline tiles folder (PREFERENCES · MAP TILES).
  // Online tiles are also saved to that folder when it is set, and shown from there if the server drops.
  var BASEMAPS = [
    { id: 'esri-img', label: 'Satellite', max: 19, attr: 'Imagery © Esri, Maxar, Earthstar Geographics' },
    { id: 'topo', label: 'Topographic', max: 17, attr: '© OpenStreetMap contributors, SRTM · style © OpenTopoMap (CC-BY-SA)' },
    { id: 'off', label: 'Offline', max: 20, attr: 'Offline tiles' }
  ];
  var baseLayer = null, baseId = 'esri-img', tilesRev = 0;
  function basemap(id) { for (var i = 0; i < BASEMAPS.length; i++) if (BASEMAPS[i].id === id) return BASEMAPS[i]; return BASEMAPS[0]; }
  function setBasemap(id) {
    var b = basemap(id);
    baseId = b.id;
    S.baseErr = null;
    store('opsgcs.basemap', b.id);
    if (baseLayer) { map.removeLayer(baseLayer); baseLayer = null; }
    if (bridge) {
      baseLayer = L.tileLayer('https://tiles.opsgcs.local/' + b.id + '/{z}/{x}/{y}' + (b.id === 'off' ? '?r=' + tilesRev : ''), { maxZoom: 20, maxNativeZoom: b.max, attribution: b.attr });
      baseLayer.addTo(map).bringToBack();
    }
    document.querySelectorAll('#basemap button').forEach(function (x) { x.classList.toggle('on', x.dataset.id === b.id); x.setAttribute('aria-checked', x.dataset.id === b.id ? 'true' : 'false'); });
    baseNote();
    renderLayerSummary();
  }
  var lyrRoute = L.layerGroup().addTo(map);
  var lyrVeh = L.layerGroup().addTo(map);
  var lyrLines = L.layerGroup().addTo(map);     // course / nav-bearing lines, turn circles (PREFERENCES)
  var lyrTraffic = L.layerGroup().addTo(map);   // ADS-B traffic
  var lyrWx = L.layerGroup().addTo(map);
  var vsOverlay = null, camOverlays = [];
  map.on('dragstart', function () { if (S.follow) setFollow(false); });

  $('zin').onclick = function () { map.zoomIn(); };
  $('zout').onclick = function () { map.zoomOut(); };
  $('fit').onclick = function () { if (!fitAll()) toast('Nothing to fit yet: no vehicle position, mission or overlay.'); };
  $('follow').onclick = function () {
    if (S.follow) { setFollow(false); toast('Follow off'); return; }
    setFollow(true);
    var a = S.st && active(S.st);
    if (a && a.hasPos) map.panTo([a.lat, a.lon]);
    else toast('Follow on: the map will centre on the selected vehicle once it reports a position.');
  };
  function setFollow(on) {
    S.follow = on;
    var b = $('follow');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  setFollow(true);

  // ---------------------------------------------------------------- map orientation: north up / vehicle up (FLY)
  // Vehicle up turns the map so the selected vehicle's heading points up, and turns follow on so the vehicle
  // stays at the centre the map turns about. PLAN is always north up. Map bearing = -heading.
  S.orient = store('opsgcs.orient') === 'veh' ? 'veh' : 'north';
  function setOrient(o) {
    S.orient = o;
    store('opsgcs.orient', o);
    var b = $('orient'), veh = o === 'veh';
    b.classList.toggle('on', veh);
    b.setAttribute('aria-pressed', veh ? 'true' : 'false');
    $('orient-txt').textContent = veh ? 'HDG' : 'N';
    b.title = veh ? 'Map orientation: vehicle up (selected vehicle\u2019s heading up). Click for north up.'
      : 'Map orientation: north up. Click for vehicle up.';
    if (veh) { setFollow(true); applyOrient(S.st); }
    else map.setBearing(0);
  }
  function applyOrient(st) {
    if (S.orient !== 'veh' || S.screen === 'PLAN') return;
    var a = st && active(st);
    if (!a || !a.hasPos || a.hdg == null) return;
    var want = ((360 - a.hdg) % 360 + 360) % 360, cur = ((bearing() % 360) + 360) % 360;
    if (Math.abs(((want - cur + 540) % 360) - 180) >= 1) map.setBearing(want);   // ignore sub-degree jitter
  }
  $('orient').onclick = function () {
    setOrient(S.orient === 'veh' ? 'north' : 'veh');
    toast(S.orient === 'veh' ? 'Vehicle up: the map turns with the selected vehicle.' : 'North up.');
  };
  map.on('rotate', function () {
    $('orient-needle').setAttribute('transform', 'rotate(' + bearing() + ')');   // the needle points to north
    // heading arrows are drawn in screen angles: redraw them for the new bearing
    Object.keys(vehMarkers).forEach(function (k) { var m = vehMarkers[k]; if (m.v) m.arrow.setIcon(vehIcon(m.v)); });
  });

  var toastTimer = null;
  function toast(text, ms) {
    var t = $('maptoast');
    t.textContent = text;
    // above the FLY bar, which may take two rows on a narrow window
    var bar = $('modebar');
    t.style.bottom = S.screen !== 'PLAN' && bar.offsetHeight > 0 && !XY.on && !document.body.classList.contains('ov-open') ? (bar.offsetHeight + 22) + 'px' : '';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 2600);
  }

  /** Fits vehicles, the mission, then any overlay; false when there is nothing on the map. */
  function fitAll() {
    if (S.screen === 'PLAN' && Ops.planFit) return Ops.planFit();
    var pts = [];
    (S.st && S.st.vehicles || []).forEach(function (v) {
      if (v.hasPos) pts.push([v.lat, v.lon]);
      if (v.home) pts.push([v.home.lat, v.home.lon]);
    });
    var m = S.st && S.st.mission;
    (m && m.items || []).forEach(function (w) { if (w.lat || w.lon) pts.push([w.lat, w.lon]); });
    if (S.msn && S.routes) S.routes.list.forEach(function (r) { pts = pts.concat(r.pts); });   // MSN on: every vehicle's mission
    if (!pts.length && vsOverlay) pts = [vsOverlay.getBounds().getSouthWest(), vsOverlay.getBounds().getNorthEast()];
    if (!pts.length && lyrWx.getLayers().length) {
      var b = L.latLngBounds([]);
      lyrWx.eachLayer(function (l) { if (l.getLatLng) b.extend(l.getLatLng()); else if (l.getBounds) b.extend(l.getBounds()); });
      if (b.isValid()) pts = [b.getSouthWest(), b.getNorthEast()];
    }
    if (!pts.length) return false;
    if (pts.length === 1) map.setView(pts[0], Math.max(map.getZoom(), 15));
    else map.fitBounds(pts, fitPad());
    return true;
  }
  /** B14 (18 Dec): FIT keeps the route clear of the mode bar and the open bottom tabs, not only the map edges. */
  function fitPad() {
    var bottom = 60, mb = $('modebar');
    if (mb && !mb.hidden && mb.offsetParent) {
      var mr = mb.getBoundingClientRect(), cr = map.getContainer().getBoundingClientRect();
      if (mr.height) bottom = Math.max(bottom, Math.round(cr.bottom - mr.top) + 16);
    }
    return { paddingTopLeft: [60, 60], paddingBottomRight: [60, bottom], maxZoom: 17 };
  }

  // ---------------------------------------------------------------- collapsible map panels
  // collapsed state is kept per screen; on PLAN the panels start collapsed to leave the map to the route
  function collapsible(panelId, hdId) {
    var p = $(panelId), h = $(hdId);
    var key = function () { return 'opsgcs.collapsed.' + panelId + (S.screen === 'PLAN' ? '.plan' : ''); };
    function set(c) { p.classList.toggle('collapsed', c); h.setAttribute('aria-expanded', c ? 'false' : 'true'); }
    function load() { var v = store(key()); set(v === null ? S.screen === 'PLAN' : v === '1'); }
    load();
    h.onclick = function () { var c = !p.classList.contains('collapsed'); set(c); store(key(), c ? '1' : '0'); };
    screenHooks.push(load);
  }
  // every titled section of the side panels folds away under its title; state kept per section
  function foldSections() {
    document.querySelectorAll('.rail-left, .rail-right, .plan-left, .plan-right').forEach(function (aside) {
      var titles = aside.querySelectorAll(':scope > .sec-title');
      titles.forEach(function (t, i) {
        var key = 'opsgcs.fold.' + aside.className.split(' ')[0] + '.' + i;
        var body = [];
        for (var n = t.nextElementSibling; n && !n.classList.contains('sec-title'); n = n.nextElementSibling) body.push(n);
        t.classList.add('fold');
        t.setAttribute('role', 'button');
        t.tabIndex = 0;
        function set(c) { t.classList.toggle('folded', c); t.setAttribute('aria-expanded', c ? 'false' : 'true'); body.forEach(function (b) { b.classList.toggle('sec-hidden', c); }); }
        set(store(key) === '1');
        function flip(e) { if (e.target.closest('button,input,select,a') && e.target !== t) return; var c = !t.classList.contains('folded'); set(c); store(key, c ? '1' : '0'); }
        t.addEventListener('click', flip);
        t.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(e); } });
      });
    });
    // footers (mission timeline, altitude profile) fold to their header line
    document.querySelectorAll('footer.timeline').forEach(function (f, i) {
      var head = f.querySelector('.tl-head'), key = 'opsgcs.fold.footer.' + i;
      head.classList.add('fold');
      head.setAttribute('role', 'button');
      head.tabIndex = 0;
      function apply() {
        var c = store(key) === '1';
        head.classList.toggle('folded', c);
        head.setAttribute('aria-expanded', c ? 'false' : 'true');
        if (f.offsetParent !== null || !c) $('app').classList.toggle('foot-folded', c && f.offsetParent !== null);
      }
      head.addEventListener('click', function (e) {
        // FLY: the bar carries the TERRAIN / ALERTS / LIVE DATA tabs; a tab opens its pane (and unfolds), the bar folds
        var tab = e.target.closest('[data-bt]');
        if (tab) { if (head.classList.contains('folded')) store(key, '0'); apply(); afterLayout(); return; }
        store(key, head.classList.contains('folded') ? '0' : '1'); apply(); afterLayout();
      });
      head.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); head.click(); } });
      screenHooks.push(function () { setTimeout(apply, 0); });
      apply();
    });
    // whole side rails hide behind a tab on the map edge
    ['left', 'right'].forEach(function (side) {
      var b = document.createElement('button');
      b.className = 'railtab ' + side;
      b.setAttribute('aria-label', 'Show or hide the ' + side + ' panel');
      $('mapwrap').appendChild(b);
      var key = 'opsgcs.rail.' + side;
      function apply() {
        var hid = store(key) === '1';
        $('app').classList.toggle('hide-' + side, hid);
        b.textContent = (side === 'left') === hid ? '\u203a' : '\u2039';
        b.title = (hid ? 'Show' : 'Hide') + ' the ' + side + ' panel';
      }
      b.onclick = function () { store(key, store(key) === '1' ? '0' : '1'); apply(); afterLayout(); };
      apply();
    });
  }
  function afterLayout() { setTimeout(function () { map.invalidateSize(); if (S.st) onState(S.st); }, 0); }
  foldSections();

  // MAP LAYERS starts closed (GIS-style button) unless it was left open
  if (store('opsgcs.collapsed.layers') === null) store('opsgcs.collapsed.layers', '1');
  if (store('opsgcs.collapsed.layers.plan') === null) store('opsgcs.collapsed.layers.plan', '1');
  collapsible('layers', 'layers-hd');
  // the GIS layers button opens and closes MAP LAYERS (the panel header closes it too)
  function syncLyr() { var open = !$('layers').classList.contains('collapsed'); $('lyr').classList.toggle('on', open); $('lyr').setAttribute('aria-pressed', open); }
  $('lyr').onclick = function () { $('layers-hd').click(); };
  $('layers-hd').addEventListener('click', function () { setTimeout(syncLyr, 0); });
  screenHooks.push(syncLyr);
  syncLyr();
  collapsible('wxcard', 'wx-hd');

  $('basemap').innerHTML = BASEMAPS.map(function (b) { return '<button data-id="' + b.id + '" role="radio">' + esc(b.label) + '</button>'; }).join('');
  $('basemap').onclick = function (e) { var x = e.target.closest('button[data-id]'); if (x) setBasemap(x.dataset.id); };
  // the offline source and folder come from the host (tilesData); a change reloads the offline layer
  S.tiles = null;
  function baseNote() {
    var t = S.tiles, n = $('base-note');
    if (!n) return;
    n.textContent = baseId !== 'off' ? (t && t.folder && t.cache ? 'Tiles also saved to the tiles folder' : '')
      : !t || !t.folder ? 'No tiles folder: set one in PREFERENCES · MAP TILES'
      : !t.sources.length ? 'No z/x/y folders or .mbtiles files in ' + t.folder
      : 'From ' + ((t.sources.filter(function (x) { return x.id === t.source; })[0] || t.sources[0]).label);
  }
  (listeners.tilesData = listeners.tilesData || []).push(function (m) {
    var was = S.tiles && (S.tiles.folder + '|' + S.tiles.source);
    S.tiles = m;
    if (was !== m.folder + '|' + m.source) { tilesRev++; if (baseId === 'off') setBasemap('off'); }
    baseNote();
  });
  // ids of the basemaps dropped in the revamp map to the nearest remaining one
  var oldBase = { 'mp': 'esri-img', 'google-sat': 'esri-img', 'google-hyb': 'esri-img', 'bing-hyb': 'esri-img', 'esri-topo': 'topo', 'google-ter': 'topo', 'osm': 'topo' };
  var sb = store('opsgcs.basemap') || 'esri-img';
  setBasemap(oldBase[sb] || sb);
  setTimeout(function () { send({ type: 'tilesGet' }); }, 0);

  // legend: collapsed by default
  $('lg-toggle').onclick = function () {
    var open = $('legend').hidden;
    $('legend').hidden = !open;
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
    store('opsgcs.legend', open ? 'open' : '');
  };
  if (store('opsgcs.legend') === 'open') $('lg-toggle').click();

  // ---------------------------------------------------------------- top bar
  document.querySelectorAll('.nav-tab').forEach(function (b) {
    b.onclick = function () {
      if (b.disabled) return;
      if (b.dataset.nav === 'PREFS') { if (Ops.params) Ops.params.close(); if (Ops.fleet) Ops.fleet.close(); if (Ops.prefs) Ops.prefs.open(); return; }
      if (b.dataset.nav === 'FLEETS') { if (Ops.params) Ops.params.close(); if (Ops.prefs) Ops.prefs.close(); if (Ops.fleet) Ops.fleet.open(); return; }
      if (Ops.fleet) Ops.fleet.close();
      if (Ops.prefs) Ops.prefs.close();
      if (Ops.params) Ops.params.close();
      setScreen(b.dataset.nav);
    };
  });
  function setScreen(name) {
    if (name !== 'PLAN') name = 'FLY';
    if (S.screen === name) return;
    S.screen = name;
    store('opsgcs.screen', name);
    $('app').classList.toggle('plan', name === 'PLAN');
    document.querySelectorAll('.nav-tab').forEach(function (b) { b.classList.toggle('active', b.dataset.nav === name); });
    if (name === 'PLAN') { map.removeLayer(lyrRoute); S.followWas = S.follow; setFollow(false); map.setBearing(0); }
    else { lyrRoute.addTo(map); if (S.followWas) setFollow(true); applyOrient(S.st); }
    screenHooks.forEach(function (f) { f(name); });
    setTimeout(function () { map.invalidateSize(); if (S.st) renderTimeline(active(S.st), S.st.mission); }, 0);
  }
  $('connect').onclick = function () {
    var l = (S.st && S.st.link) || {};
    if (!l.connected) { send({ type: 'connect', port: $('port').value, baud: $('baud').value }); return; }
    var sel = ((S.st && S.st.links) || []).filter(function (x) { return x.active; })[0];
    linkDropConfirm(sel || { name: l.port || 'selected link', vehicles: [] }, 'DISCONNECT', function () { send({ type: 'connect', port: $('port').value, baud: $('baud').value }); });
  };
  /** O1 (18 Dec): closing a link or DISCONNECT is held like any command and names every vehicle the link carries,
   *  airborne ones first and in red: their telemetry and commands stop with it (the vehicles' own GCS failsafe takes over). */
  function linkVehicles(l) {
    var names = l.vehicles || [];
    return ((S.st && S.st.vehicles) || []).filter(function (v) { return (l.name && v.link === l.name) || names.indexOf(v.name) >= 0; });
  }
  function linkDropConfirm(l, verb, go) {
    var vs = linkVehicles(l), air = vs.filter(function (v) { return v.inAir; }), grd = vs.filter(function (v) { return !v.inAir; });
    var facts = [['Link', l.name || '--']];
    if (air.length) facts.push(['Airborne', air.map(function (v) { return v.name; }).join(', ') + ': no telemetry or commands from here until a link is back; each vehicle\'s GCS failsafe decides what it does', 'warning']);
    if (grd.length) facts.push(['On the ground', grd.map(function (v) { return v.name; }).join(', ')]);
    if (!vs.length) facts.push(['Vehicles', 'none heard on this link']);
    confirmHold({
      kicker: air.length ? 'LINK · AIRBORNE VEHICLES' : 'LINK', title: verb + ' ' + (l.name || 'link') + '?', veh: vs.map(function (v) { return v.name; }).join(' · '),
      facts: facts, hold: 'Hold to ' + verb.toLowerCase(), onConfirm: go
    });
  }
  $('port').onchange = $('baud').onchange = function () { S.userPicked = true; };
  // the role is a sign only: padlocked buttons ask for the PIN (pin dialog below)
  var PIN = { mode: 'enter', timer: null };
  var PIN_FOR = { CONFIG: 'open Mission Planner\'s own config', SIM: 'open the simulator', PREFS: 'change engineer preferences' };
  function pinClose() { $('pinmodal').hidden = true; $('pin-1').value = $('pin-2').value = ''; clearInterval(PIN.timer); }
  function pinWait(sec) {
    clearInterval(PIN.timer);
    var end = Date.now() + sec * 1000;
    var tick = function () {
      var left = Math.ceil((end - Date.now()) / 1000);
      $('pin-ok').disabled = left > 0;
      $('pin-err').textContent = left > 0 ? 'Too many wrong PINs: try again in ' + left + ' s' : '';
      if (left <= 0) { clearInterval(PIN.timer); $('pin-1').focus(); }
    };
    tick(); PIN.timer = setInterval(tick, 500);
  }
  $('pin-form').onsubmit = function (e) {
    e.preventDefault();
    if (!$('pin-1').value) { $('pin-1').focus(); return; }
    send({ type: 'pinTry', pin: $('pin-1').value, pin2: PIN.mode === 'set' ? $('pin-2').value : undefined });
  };
  $('pin-cancel').onclick = pinClose;
  $('pinmodal').addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); pinClose(); } });

  // ---------------------------------------------------------------- links (several MAVLink links at once)
  var LP = { open: false, formSig: '' };
  var PSEUDO = /^(AUTO|TCP|UDP|UDPCL|WS|PRESET)$/i;
  function linkPanel(open) {
    LP.open = open;
    $('linkpanel').hidden = !open;
    $('links').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('links').classList.toggle('active', open);
    if (open) { var r = $('links').getBoundingClientRect(); $('linkpanel').style.left = Math.max(8, Math.min(innerWidth - 420, r.left)) + 'px'; $('linkpanel').style.right = 'auto'; }
    if (open) { renderLinks(S.st || {}); lpKind(); }
  }
  $('links').onclick = function (e) { e.stopPropagation(); linkPanel(!LP.open); };
  $('lp-x').onclick = function () { linkPanel(false); };
  document.addEventListener('mousedown', function (e) {
    if (LP.open && !$('linkpanel').contains(e.target) && e.target !== $('links') && !$('links').contains(e.target)) linkPanel(false);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && LP.open && $('modal').hidden) linkPanel(false); });

  var LP_DEFAULTS = { udp: { port: '14550' }, tcp: { host: '127.0.0.1', port: '5760' }, udpclient: { host: '127.0.0.1', port: '14550' } };
  function lpKind() {
    var k = $('lp-kind').value, net = k !== 'serial';
    $('lp-host-l').hidden = !(k === 'tcp' || k === 'udpclient');
    $('lp-port-l').hidden = !net;
    $('lp-serial-l').hidden = $('lp-baud-l').hidden = net;
    if (LP.kind !== k) {
      var d = LP_DEFAULTS[k] || {};
      if (d.host) $('lp-host').value = d.host;
      if (d.port) $('lp-port').value = k === 'udp' ? freeUdpPort() : d.port;
      LP.kind = k;
    }
  }
  /** Next UDP port not already listened on, from 14550 up. */
  function freeUdpPort() {
    var used = {};
    ((S.st && S.st.links) || []).forEach(function (l) { var m = /^UDP :(\d+)$/.exec(l.name || ''); if (m) used[m[1]] = 1; });
    for (var p = 14550; p < 14600; p++) if (!used[p]) return String(p);
    return '14550';
  }
  $('lp-kind').onchange = lpKind;
  $('lp-add').onclick = function () {
    var k = $('lp-kind').value;
    send({ type: 'linkAdd', kind: k, host: $('lp-host').value.trim(), port: k === 'serial' ? $('lp-serial').value : $('lp-port').value.trim(), baud: $('lp-baud').value });
  };
  $('lp-list').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-id]');
    if (!b) return;
    if (b.dataset.act === 'cancel') { send({ type: 'linkCancel', id: b.dataset.id }); return; }
    var l = ((S.st && S.st.links) || []).filter(function (x) { return String(x.id) === b.dataset.id; })[0] || { name: b.dataset.id };
    linkDropConfirm(l, b.textContent.trim() === 'Disconnect' ? 'DISCONNECT' : 'CLOSE', function () { send({ type: 'linkClose', id: b.dataset.id }); });
  });

  function renderLinks(st) {
    var ls = st.links || [], open = ls.filter(function (l) { return !l.connecting; });
    $('links-n').textContent = open.length;
    $('links-n').classList.toggle('on', open.length > 0);
    if (!LP.open) return;
    var html = ls.map(function (l) {
      var cls, status, btn;
      if (l.connecting) { cls = 'wait'; status = esc(l.status || 'Opening') + '\u2026'; btn = '<button data-id="' + esc(l.id) + '" data-act="cancel">Cancel</button>'; }
      else {
        var stale = l.lastRx == null || l.lastRx > 5;
        cls = stale ? 'stale' : 'ok';
        status = l.lastRx == null ? '<span class="lv-caution">No vehicle heard yet</span>' : stale ? '<span class="lv-caution">No data for ' + Math.round(l.lastRx) + ' s</span>' : 'Receiving';
        btn = '<button data-id="' + esc(l.id) + '" data-act="close"' + (open.length === 1 ? ' title="Same as DISCONNECT"' : '') + '>' + (open.length === 1 ? 'Disconnect' : 'Close') + '</button>';
      }
      return '<div class="lp-item ' + cls + '"><div class="nm">' + esc(l.name) + (l.active ? '<span class="tag">SELECTED</span>' : '') + '</div>' + btn +
        '<div class="st">' + status + '</div>' +
        (l.connecting ? '' : '<div class="vs">' + ((l.vehicles || []).length ? (l.vehicles || []).map(esc).join(' \u00b7 ') : 'no vehicles') + '</div>') + '</div>';
    }).join('') || '<div class="lp-note" style="padding:0">No link open. Use CONNECT in the top bar or add one below.</div>';
    setHtml($('lp-list'), html);
    var l = st.link || {};
    var sig = (l.ports || []).join('|') + '#' + (l.bauds || []).join('|');
    if (sig !== LP.formSig && !$('linkpanel').contains(document.activeElement)) {
      var serial = (l.ports || []).filter(function (p) { return !PSEUDO.test(p); });
      fillSelect($('lp-serial'), serial.length ? serial : ['(no serial ports)'], $('lp-serial').value);
      fillSelect($('lp-baud'), l.bauds || ['57600'], $('lp-baud').value || '57600');
      if (!$('lp-baud').value || LP.formSig === '') $('lp-baud').value = '57600';
      LP.formSig = sig;
    }
  }

  function fillSelect(sel, items, current) {
    var html = items.map(function (p) { return '<option' + (p === current ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('');
    setHtml(sel, html);
  }

  function renderTop(st) {
    renderLinks(st);
    $('brand').textContent = st.product || 'HCDI GCS';
    var l = st.link || {};
    var sig = (l.ports || []).join('|') + '#' + (l.bauds || []).join('|');
    if (sig !== S.portsSig || l.connected || !S.userPicked) {
      fillSelect($('port'), l.ports || [], S.userPicked && !l.connected ? $('port').value : l.port);
      fillSelect($('baud'), l.bauds || [], S.userPicked && !l.connected ? $('baud').value : String(l.baud));
      S.portsSig = sig;
    }
    $('port').disabled = $('baud').disabled = !!l.connected;
    var c = $('connect');
    c.textContent = l.connected ? 'DISCONNECT' : 'CONNECT';
    c.classList.toggle('on', !!l.connected);
    var r = $('role');
    r.textContent = st.role || 'OPERATOR';
    r.classList.toggle('eng', st.role === 'ENGINEER');
    // engineer screens stay in view for the operator, locked: a click asks for the PIN first (host)
    $('engnav').classList.toggle('locked', st.role !== 'ENGINEER');
  }
  $('engnav').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-eng]');
    if (!b) return;
    var eng = S.st && S.st.role === 'ENGINEER';
    // CONFIG is the web PARAMETERS screen now: anyone reads, the PIN unlocks changes inside it
    if (b.dataset.eng === 'CONFIG') { if (Ops.params) { if (Ops.params.isOpen()) Ops.params.close(); else Ops.params.open(); } return; }
    if (b.dataset.eng === 'SIM') {
      // the simulator lives on PLAN: from PARAMETERS or PREFERENCES go there first
      var fromOv = (Ops.params && Ops.params.isOpen()) || (Ops.prefs && Ops.prefs.isOpen());
      if (Ops.params) Ops.params.close();
      if (Ops.prefs) Ops.prefs.close();
      if (fromOv || S.screen !== 'PLAN') setScreen('PLAN');
      if (eng) { if (fromOv && Ops.simOpen) Ops.simOpen(); else if (Ops.simToggle) Ops.simToggle(); return; }
    }
    send({ type: 'engScreen', screen: b.dataset.eng });   // operator: the host asks for the PIN, then opens it
  });

  setInterval(function () {
    var d = new Date();
    $('clock').textContent = d.toISOString().substr(11, 8) + 'Z';
  }, 500);

  // ---------------------------------------------------------------- helpers
  function active(st) {
    var a = null;
    (st.vehicles || []).forEach(function (v) { if (v.active) a = v; });
    return a;
  }
  function lvOf(v, key) {
    var r = 0;
    (v && v.health || []).forEach(function (h) { if (h.key === key) r = h.level; });
    return r;
  }
  // ---------------------------------------------------------------- display units (page-side; everything internal stays SI)
  // Altitude m | ft, speed m/s | kt | km/h | mph, distance km | nm | mi. Inputs show the chosen unit and convert back.
  var UN = { alt: store('opsgcs.u.alt') || 'm', spd: store('opsgcs.u.spd') || 'm/s', dist: store('opsgcs.u.dist') || 'km' };
  var AF = { m: 1, ft: 3.280839895 }, SF = { 'm/s': 1, kt: 1.943844492, 'km/h': 3.6, mph: 2.236936292 };
  var DF = { km: { big: 1000, sm: 'm', smF: 1 }, nm: { big: 1852, sm: 'ft', smF: 3.280839895 }, mi: { big: 1609.344, sm: 'ft', smF: 3.280839895 } };
  if (!AF[UN.alt]) UN.alt = 'm';
  if (!SF[UN.spd]) UN.spd = 'm/s';
  if (!DF[UN.dist]) UN.dist = 'km';
  function ok(x) { return x != null && isFinite(x); }
  var U = {
    units: UN,
    // altitude / height
    aL: function () { return UN.alt; },
    aN: function (m) { return ok(m) ? m * AF[UN.alt] : NaN; },
    aR: function (m) { return ok(m) ? Math.round(m * AF[UN.alt]) : '--'; },
    a: function (m) { return ok(m) ? Math.round(m * AF[UN.alt]) + ' ' + UN.alt : '--'; },
    aIn: function (v) { return v / AF[UN.alt]; },
    // speed
    sL: function () { return UN.spd; },
    sN: function (ms) { return ok(ms) ? ms * SF[UN.spd] : NaN; },
    s: function (ms, dec) { return ok(ms) ? (ms * SF[UN.spd]).toFixed(dec == null ? 0 : dec) + ' ' + UN.spd : '--'; },
    sIn: function (v) { return v / SF[UN.spd]; },
    // vertical speed: m/s, or ft/min with feet
    vs: function (ms) {
      if (!ok(ms)) return '--';
      var t = UN.alt === 'ft' ? Math.round(ms * 196.850394) : ms.toFixed(1);
      return (ms >= 0 ? '+' : '') + t;
    },
    vsL: function () { return UN.alt === 'ft' ? 'ft/min' : 'm/s'; },
    // distance: small values in m or ft, otherwise km / nm / mi
    dL: function () { return UN.dist; },
    dN: function (m) { return ok(m) ? m / DF[UN.dist].big : NaN; },
    dIn: function (v) { return v * DF[UN.dist].big; },
    d: function (m, dec) {
      if (!ok(m)) return '--';
      var D = DF[UN.dist];
      if (m < D.big * (UN.dist === 'km' ? 1 : 0.2)) return Math.round(m * D.smF) + ' ' + D.sm;
      return (m / D.big).toFixed(dec == null ? 2 : dec) + ' ' + UN.dist;
    },
    set: function (k, v) {
      UN[k] = v; store('opsgcs.u.' + k, v);
      unitHooks.forEach(function (f) { try { f(); } catch (e) { console.error(e); } });
    },
    onChange: function (f) { unitHooks.push(f); }
  };
  var unitHooks = [];
  function fmtDist(m) { return U.d(m); }
  function fmtDur(s) {
    if (!(s >= 0) || !isFinite(s)) return '--:--';
    s = Math.round(s);
    var h = Math.floor(s / 3600), mi = Math.floor(s % 3600 / 60), se = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h ? h + ':' + p(mi) + ':' + p(se) : p(mi) + ':' + p(se);
  }
  function stateText(v) {
    if (!v || !v.connected) return ['--', 'unknown'];
    if (v.failsafe) return ['FAILSAFE', 'warning'];
    return v.armed ? ['ARMED', 'caution'] : ['DISARMED', 'ok'];
  }

  // ---------------------------------------------------------------- strip, fleet, health
  function renderStrip(v) {
    if (!$('s-veh')) return;   // FLY has no top strip since 14 Dec: the fleet card drop-down carries it
    $('s-veh').textContent = v ? v.name : 'NO VEHICLE';
    $('s-veh').className = 'val mono ' + (v && v.connected ? 'accent' : 'lv-unknown');
    $('s-mode').textContent = v && v.mode ? v.mode.toUpperCase() : '--';
    var s = stateText(v);
    $('s-state').textContent = s[0];
    $('s-state').className = 'val mono lv-' + s[1];
    var keys = ['LINK', 'BATT', 'GPS', 'EKF', 'VIBE'];
    var hs = (v && v.health) || keys.map(function (k) { return { key: k, level: 0, value: '--', detail: '' }; });
    $('s-health').innerHTML = hs.map(function (h) {
      var lv = LV[h.level] || 'unknown';
      return '<div class="cell k-' + esc(h.key) + ' bl-' + lv + '" title="' + esc(h.detail) + '"><div class="lbl">' + esc(h.key) +
        '</div><div class="val mono lv-' + lv + '">' + esc(h.value) + (h.extra ? ' <small>' + esc(h.extra) + '</small>' : '') + '</div></div>';
    }).join('');
  }

  // select on press: the list is redrawn 4 times a second, and a click whose button was replaced between press and
  // release never arrives (it looked like a first click that did nothing)
  // ---------------------------------------------------------------- command set (phase 4)
  // Click a card: focus (HUD, camera, map follow). Ctrl-click: add to / take out of the command set. A group chip
  // (ALL, a FLEET role, a vehicle type) sets the command set to those vehicles. With two or more in the set the
  // verb bar commands all of them.
  S.set = [];
  function setKeys() {
    var have = {};
    ((S.st && S.st.vehicles) || []).forEach(function (v) { have[v.key] = 1; });
    S.set = S.set.filter(function (k) { return have[k]; });
    return S.set;
  }
  function camKeysSend() { send({ type: 'layers', camKeys: setKeys().length > 1 ? setKeys().slice() : [] }); }
  function setChanged() {
    mbSig = ''; fleetSig = '';
    camKeysSend();
    if (S.st) { renderFleet(S.st); renderModeBar(S.st, active(S.st)); renderVehicles(S.st); renderAlerts(S.st.alerts, true); }
    selHooks.forEach(function (f) { f(); });
  }
  var selHooks = [];
  /** The vehicles that commands go to: the selection when two or more are ticked, else the focused vehicle. */
  function targets(st) {
    st = st || S.st;
    var keys = setKeys(), vs = (st && st.vehicles) || [];
    if (keys.length > 1) return vs.filter(function (v) { return keys.indexOf(v.key) >= 0; });
    var a = active(st);
    return a ? [a] : [];
  }
  function setToggle(key) {
    var a = active(S.st);
    if (!S.set.length && a) S.set.push(a.key);   // the focused vehicle starts the selection
    var i = S.set.indexOf(key);
    if (i >= 0) S.set.splice(i, 1);
    else S.set.push(key);
    // the focus stays inside the selection
    if (S.set.length && a && S.set.indexOf(a.key) < 0) { S.pendingSel = S.set[0]; send({ type: 'select', key: S.set[0] }); }
    if (S.set.length === 1) { var only = S.set[0]; S.set = []; if (!a || a.key !== only) { S.pendingSel = only; send({ type: 'select', key: only }); } }
    if (S.set.length > 1) S.exp = null;   // the details are one vehicle's: a selection closes them
    setChanged();
  }
  function groupsOf(vs) {
    var g = [{ id: 'all', label: 'ALL', keys: vs.map(function (v) { return v.key; }) }];
    var by = {};
    vs.forEach(function (v) {
      if (v.roleTag) (by['r:' + v.roleTag] = by['r:' + v.roleTag] || { id: 'r:' + v.roleTag, label: v.roleTag, title: 'FLEET role ' + (v.roleName || v.roleTag), keys: [] }).keys.push(v.key);
      var c = isVtol(v) ? 'VTOL' : { Plane: 'FW', Copter: 'MR', Rover: 'UGV' }[v.vclass];
      if (c) (by['c:' + c] = by['c:' + c] || { id: 'c:' + c, label: c, title: c === 'VTOL' ? 'All QuadPlanes' : 'All ' + v.vclass.toLowerCase() + 's', keys: [] }).keys.push(v.key);
    });
    Object.keys(by).sort().forEach(function (k) { if (by[k].keys.length > 1 || k[0] === 'r') g.push(by[k]); });
    return g;
  }
  var fleetSig = '';
  function renderGroups(vs) {
    var el = $('fleet-groups');
    if (vs.length < 2) { el.innerHTML = ''; return; }
    var cur = setKeys().slice().sort().join(',');
    // 15 Dec: no SELECTED banner here; the tick boxes, the gold cards and the ACTIONS banner show the selection
    el.innerHTML = groupsOf(vs).map(function (g) {
      var on = cur && cur === g.keys.slice().sort().join(',');
      return '<button class="fg' + (on ? ' on' : '') + '" data-g="' + esc(g.id) + '" title="' + esc((g.title || 'All vehicles') + ': command these ' + g.keys.length + ' together') + '">' + esc(g.label) + '<small>' + g.keys.length + '</small></button>';
    }).join('');
  }
  // pointerdown, not click: the fleet redraws 4×/s and a click on a redrawn chip is lost
  $('fleet-groups').addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    if (e.target.closest('#fg-clear')) { S.set = []; setChanged(); return; }
    var b = e.target.closest('[data-g]');
    if (!b) return;
    var g = groupsOf((S.st && S.st.vehicles) || []).filter(function (x) { return x.id === b.dataset.g; })[0];
    if (!g) return;
    S.set = b.classList.contains('on') || g.keys.length < 2 ? [] : g.keys.slice();
    setChanged();
  });
  $('fleet').addEventListener('click', function (e) {
    var x = e.target.closest('[data-cancel]');
    if (x) { e.stopPropagation(); send({ type: 'verbCancel', key: x.dataset.cancel }); }
  });
  // Selection (15 Dec). A click on a card or a vehicle on the map selects that vehicle alone: it gets the focus (HUD,
  // camera, follow, LIVE DATA) and every command (mode bar, ACTIONS, engineer buttons) goes to it. A click anywhere on
  // the card that is already selected folds or opens its details. The tick box on a card (or Ctrl-click, on the map
  // too) adds it to or takes it out of the selection; with two or more selected, every command goes to all of them
  // and the confirm lists each one.
  function pick(key, additive, fromMap) {
    if (additive) { setToggle(key); return; }
    var a = active(S.st);
    var only = !setKeys().length || (S.set.length === 1 && S.set[0] === key);
    if (a && a.key === key && only) { if (!fromMap) { S.exp = S.exp === key ? null : key; fleetSig = ''; if (S.st) renderFleet(S.st); } return; }
    S.set = [];
    S.exp = fromMap ? null : key;
    document.querySelectorAll('#fleet .veh').forEach(function (x) { x.classList.toggle('active', x.dataset.key === key); });
    S.pendingSel = key;
    send({ type: 'select', key: key });
    setFollow(true);
    setChanged();
  }
  $('fleet').addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    if (e.target.closest('[data-cancel]')) return;
    var b = e.target.closest('.veh');
    if (!b) return;
    e.preventDefault();
    pick(b.dataset.key, !!(e.ctrlKey || e.metaKey || e.target.closest('.vsel')));
  });
  $('fleet').addEventListener('keydown', function (e) {
    var b = e.target.closest('.veh');
    if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(b.dataset.key, e.ctrlKey || e.metaKey); }
  });

  function renderFleet(st) {
    var vs = st.vehicles || [];
    var act = active(st);
    if (S.exp && (!act || act.key !== S.exp) && S.pendingSel !== S.exp) S.exp = null;   // details follow the focus, or close
    $('fleet-title').textContent = 'FLEET · ' + vs.length;
    if (!vs.length) { $('fleet').innerHTML = '<div class="empty">No vehicles. Connect a link to populate the fleet.</div>'; S.exp = null; renderVdetPop(st); return; }
    var multiLink = (st.links || []).filter(function (l) { return !l.connecting; }).length > 1;
    renderGroups(vs);
    var inSet = {};
    setKeys().forEach(function (k) { inSet[k] = 1; });
    $('fleet').innerHTML = vs.map(function (v) {
      var s = stateText(v);
      var worst = LV[v.worst] || 'unknown';
      var bl = lvOf(v, 'BATT'), ll = lvOf(v, 'LINK');
      // returning home: a flashing RETURNING strip; the phase comes from the clock so the 4/s redraw does not restart it
      var rtl = /^(RTL|QRTL|SMART_RTL|SMARTRTL|AUTO_RTL)$/i.test(v.mode || '');
      var flash = rtl ? ' style="animation-delay:-' + (Date.now() % 1000) + 'ms"' : '';
      var many = setKeys().length > 1, chosen = many ? !!inSet[v.key] : !!v.active;
      return '<button class="veh' + (v.active ? ' active' : '') + (rtl ? ' rtl' : '') + (chosen ? ' chosen' : '') + '' + '" data-key="' + esc(v.key) + '" style="border-left-color:var(--' + (rtl ? 'warning' : worst === 'unknown' ? 'unknown' : worst) + ')">' +
        '<span class="vsel' + (chosen ? ' on' : '') + '" role="checkbox" aria-checked="' + chosen + '" title="' + (chosen ? 'Selected: commands go to it. Tick off to leave it out' : 'Tick to add it to the selection (commands go to every ticked vehicle)') + '"></span>' +
        (rtl ? '<div class="rtlbar"' + flash + '>RETURNING HOME' + (v.distHome > 0 ? ' · ' + fmtDist(v.distHome) : '') + '</div>' : '') +
        (v.paused ? '<div class="pausebar">PAUSED · ' + fmtDur(v.paused.min * 60) + '</div>' : '') +
        '<div class="top"><span class="name mono">' + esc(v.name) + (v.roleTag ? ' <i class="rtag" title="' + esc(v.roleName || '') + '">' + esc(v.roleTag) + '</i>' : '') + '</span>' + taskChip(v, s) + '</div>' +
        '<div class="nums mono"><span class="' + (bl >= 2 ? 'lv-' + LV[bl] : '') + '">BATT ' + (v.battPct >= 0 ? v.battPct + '%' : v.battV.toFixed(1) + 'V') + '</span>' +
        '<span class="' + (ll >= 2 ? 'lv-' + LV[ll] : '') + '">LINK ' + v.linkPct + '%</span>' +
        '<span>' + U.a(v.alt) + '</span><span>' + (v.wpCount > 1 ? 'WP ' + v.wp + '/' + (v.wpCount - 1) : (v.mode || '').toUpperCase()) + '</span>' + enduSpan(v) + '</div>' +
        cmdLine(v) +
        (v.pending ? '<div class="pendl"><span>' + esc(v.pending.text) + '</span>' + (v.pending.cancel ? '<span class="x" data-cancel="' + esc(v.key) + '" title="Cancel">×</span>' : '') + '</div>' : '') +
        (v.active ? '<span class="vexp side' + (S.exp === v.key ? ' open' : '') + '" aria-expanded="' + (S.exp === v.key) + '" title="' + (S.exp === v.key ? 'Click the card to close the details' : 'Click the card for full health and vehicle data') + '"><i></i></span>' : '') +
        (multiLink && v.link ? '<div class="via mono">via ' + esc(v.link) + '</div>' : '') + '</button>';
    }).join('');
    renderVdetPop(st, multiLink);
  }
  // the details panel beside the fleet (15 Dec): level with the card, over the map's left edge
  var vpSig = '';
  function renderVdetPop(st, multiLink) {
    var pop = $('vdet-pop'), v = S.exp && (st.vehicles || []).filter(function (x) { return x.key === S.exp; })[0];
    if (!v || S.screen === 'PLAN' || $('app').classList.contains('hide-left')) { if (!pop.hidden) { pop.hidden = true; vpSig = ''; } return; }
    var card = document.querySelector('#fleet .veh[data-key="' + (window.CSS && CSS.escape ? CSS.escape(v.key) : v.key) + '"]');
    var rail = document.querySelector('.rail-left').getBoundingClientRect();
    var cr = card ? card.getBoundingClientRect() : rail;
    pop.hidden = false;
    $('vp-name').textContent = v.name;
    $('vp-sub').textContent = (v.firmware || '') + ' · sysid ' + v.sysid;
    var html = vehDetail(v, multiLink);
    if (html !== vpSig) { vpSig = html; $('vp-body').innerHTML = html; }
    var tools = document.querySelector('.map-tools'), tr = tools && tools.getBoundingClientRect();
    pop.style.left = ((tr && tr.width ? tr.right : rail.right) + 8) + 'px';   // clear of the map tools (CAM, zoom, …)
    var maxTop = innerHeight - pop.offsetHeight - 12;
    pop.style.top = Math.max(rail.top + 6, Math.min(cr.top, maxTop)) + 'px';
  }
  $('vp-x').addEventListener('click', function () { S.exp = null; fleetSig = ''; if (S.st) renderFleet(S.st); });
  addEventListener('keydown', function (e) { if (e.key === 'Escape' && S.exp && !$('vdet-pop').hidden) { S.exp = null; if (S.st) renderFleet(S.st); } });
  addEventListener('resize', function () { if (S.st && S.exp) renderVdetPop(S.st); });
  $('fleet').addEventListener('scroll', function () { if (S.st && S.exp) renderVdetPop(S.st); });
  document.querySelector('.rail-left').addEventListener('scroll', function () { if (S.st && S.exp) renderVdetPop(S.st); });

  // ---------------------------------------------------------------- fleet card drop-down (14 Dec): full health + vehicle data
  // One card open at a time; selecting a vehicle opens its card (the chevron folds it, or opens another).
  S.exp = null;
  function enduSpan(v) {
    var e = Ops.enduOf ? Ops.enduOf(v) : null;
    if (!e || !(e.sec >= 0)) return '';
    return '<span class="endu ' + e.status + '" title="Flight time left before the battery reserve (' + esc(e.src) + ')' + (e.status === 'red' ? ': not enough to finish the route and get home' : e.status === 'amber' ? ': within 20 % of what the route needs' : '') + '">END ' + fmtDur(e.sec) + '</span>';
  }
  function fx(n, d) { return n == null || !isFinite(n) ? '--' : (+n).toFixed(d == null ? 0 : d); }
  function vehDetail(v, multiLink) {
    var d = v.det || {}, rows = [];
    var hs = (v.health || []).map(function (h) {
      var lv = LV[h.level] || 'unknown';
      return '<span class="dot ' + lv + '"></span><b>' + esc(h.key) + '</b><span class="mono lv-' + lv + '">' + esc(h.value) + '</span><span>' + esc(h.extra || h.detail || '') + '</span>';
    }).join('');
    var e = Ops.enduOf ? Ops.enduOf(v) : null;
    function row(k, val, cls) { rows.push('<i>' + k + '</i><span class="mono' + (cls ? ' ' + cls : '') + '">' + val + '</span>'); }
    row('STATE', stateText(v)[0] + (d.prearm === false && !v.armed ? ' · <em class="lv-caution">PREARM FAIL</em>' : ''));
    row('MODE', esc((v.mode || '--').toUpperCase()) + (v.task ? ' · ' + esc(v.task.text) : ''));
    row('ALT', U.a(v.alt) + ' rel · ' + (v.agl != null ? U.a(v.agl) + ' AGL · ' : '') + U.a(v.altAmsl) + ' AMSL');
    row('SPEED', 'GS ' + U.s(v.gs || 0, 1) + ' · AS ' + U.s(v.as || 0, 1) + ' · VS ' + fx(v.vs, 1) + ' m/s');
    row('HEADING', pad3(v.hdg) + '° · course ' + pad3(v.cog) + '°');
    if (v.windMs > 0) row('WIND', pad3(v.windFrom) + '° ' + U.s(v.windMs, 1));
    row('BATTERY', fx(v.battV, 1) + ' V · ' + fx(d.battA, 1) + ' A · ' + fx(d.battUsed) + (d.battCap ? ' / ' + fx(d.battCap) : '') + ' mAh' + (v.battPct >= 0 ? ' · ' + v.battPct + ' %' : ''));
    if (e && e.sec >= 0) row('ENDURANCE', fmtDur(e.sec) + ' to reserve · ' + esc(e.src), 'endu ' + e.status);
    row('GPS', (d.fix >= 3 ? '3D' : d.fix === 2 ? '2D' : d.fix != null ? 'no fix' : '--') + ' · ' + fx(d.sats) + ' sats · HDOP ' + fx(d.hdop, 1));
    if (d.ekf) row('EKF', 'vel ' + fx(d.ekf.vel, 2) + ' · pos ' + fx(d.ekf.posH, 2) + '/' + fx(d.ekf.posV, 2) + ' · mag ' + fx(d.ekf.comp, 2) + ' · terr ' + fx(d.ekf.terr, 2));
    if (d.vibe) row('VIBE', 'X ' + fx(d.vibe[0]) + ' Y ' + fx(d.vibe[1]) + ' Z ' + fx(d.vibe[2]) + ' m/s² · clip ' + (d.clip || []).join('/'), (d.clip || []).some(function (c) { return c > 0; }) ? 'lv-caution' : '');
    row('LINK', v.linkPct + ' %' + (d.linkAge != null ? ' · heard ' + fx(d.linkAge, 1) + ' s ago' : '') + (d.rssi ? ' · RSSI ' + fx(d.rssi) : '') + (v.link ? ' · ' + esc(v.link) : ''), d.linkAge > 5 ? 'lv-warning' : d.linkAge > 2 ? 'lv-caution' : '');
    row('HOME', fmtDist(v.distHome) + ' · air ' + fmtDur(v.timeInAir));
    if (v.wpCount > 1) row('MISSION', 'WP ' + v.wp + '/' + (v.wpCount - 1) + ' · ' + fmtDist(v.wpDist) + ' to go');
    row('LIMITS', (d.maxBank ? 'bank ' + d.maxBank + '°' : '') + (d.cruise ? ' · cruise ' + U.s(d.cruise, 1) : '') + ' · sysid ' + esc(v.sysid) + ' · ' + esc(v.firmware || ''));
    return '<div class="vdet"><div class="health-grid vh">' + hs + '</div><div class="vtab">' + rows.join('') + '</div></div>';
  }

  function renderHealth(v) {
    if (!$('health')) return;   // folded into the fleet card drop-down (14 Dec)
    $('health-title').textContent = (v ? v.name + ' ' : '') + 'HEALTH';
    var hs = (v && v.health) || [];
    if (!hs.length) { $('health').innerHTML = '<span></span><span class="muted" style="grid-column:2/5">No vehicle selected.</span>'; return; }
    $('health').innerHTML = hs.map(function (h) {
      var lv = LV[h.level] || 'unknown';
      return '<span class="dot ' + lv + '"></span><b>' + esc(h.key) + '</b><span class="mono lv-' + lv + '">' + esc(h.value) + '</span><span>' + esc(h.detail) + '</span>';
    }).join('');
  }

  // ---------------------------------------------------------------- map content
  var vehMarkers = {};
  function vehIcon(v) {
    if (Ops.app6 && Ops.app6.on()) { var sym = Ops.app6.vehicleIcon(v); if (sym) return sym; }
    var chosen = isChosen(v);
    var col = chosen ? '#E0A832' : (v.worst >= 3 ? '#E5484D' : v.worst === 2 ? '#E8B32E' : '#D8DEE6');
    return L.divIcon({
      className: '', iconSize: [28, 28], iconAnchor: [14, 14],
      html: '<svg width="28" height="28" viewBox="-14 -14 28 28" style="transform:rotate(' + ((v.hdg || 0) + bearing()) + 'deg)">' + (v.active ? '<circle r="13" fill="#E0A83233" stroke="#E0A832" stroke-width="2.2"/>' : chosen ? '<circle r="13" fill="#E0A8322E" stroke="#E0A832" stroke-width="1.5" stroke-dasharray="3 2"/>' : '') + enduRing(v) + '<path d="M0 -12 L8 10 L0 5 L-8 10Z" fill="' + col + '" stroke="#05080C" stroke-width="1.5"/></svg>'
    });
  }
  /** A vehicle that commands go to: in the selection (two or more ticked), else the focused one. */
  function isChosen(v) { var k = setKeys(); return k.length > 1 ? k.indexOf(v.key) >= 0 : !!v.active; }
  // endurance short (14 Dec): a ring round the vehicle, amber within 20 % of what the route needs, red past the reserve
  function enduRing(v) {
    var e = Ops.enduOf ? Ops.enduOf(v) : null;
    if (!e || (e.status !== 'red' && e.status !== 'amber')) return '';
    return '<circle r="13" fill="none" stroke="' + (e.status === 'red' ? '#E5484D' : '#E8B32E') + '" stroke-width="2.5"' + (e.status === 'red' ? ' class="blink"' : '') + '/>';
  }
  function calloutIcon(v) {
    // APP-6 symbols carry callsign, altitude, speed and mode in their own text fields
    if (Ops.app6 && Ops.app6.on()) return L.divIcon({ className: '', iconSize: [0, 0], html: '' });
    var w = v.worst >= 3 ? ' warning' : v.worst === 2 ? ' caution' : '';
    var txt = '<b>' + esc(v.name) + '</b>';   // name only; speed, heading, altitude and mode in the hover box
    return L.divIcon({ className: '', iconSize: null, iconAnchor: [-16, 12], html: '<div class="callout' + w + (isChosen(v) ? ' chosen' : '') + '">' + txt + '</div>' });
  }

  // task state chip: what the vehicle is doing (host: TaskState), coloured by column of the state map:
  // ground grey, on mission green, off mission purple, recovery orange. Falls back to ARMED · MODE.
  function taskChip(v, s) {
    if (!v.task) return '<span class="st lv-' + s[1] + '">' + s[0] + ' · ' + esc((v.mode || '--').toUpperCase()) + '</span>';
    return '<span class="tchip g-' + esc(v.task.group) + '" title="' + esc(v.task.basis + ' · mode ' + (v.mode || '?').toUpperCase()) + '">' + esc(v.task.text) + '</span>';
  }
  // the last command's progress: sent → accepted → in effect (or failed / no effect yet)
  var STAGES = ['sent', 'accepted', 'effect'];
  function cmdLine(v) {
    var c = v.cmd;
    if (!c) return '';
    var bad = c.stage === 'failed' || c.stage === 'late';
    var n = c.stage === 'effect' ? 3 : c.stage === 'accepted' || c.stage === 'late' ? 2 : c.stage === 'failed' ? 1 : 1;
    var marks = STAGES.map(function (st, i) {
      var on = i < n, fail = bad && i === n;
      return '<i class="cst' + (on ? ' on' : '') + (fail ? ' bad' : '') + '"></i><span' + (on ? ' class="on"' : '') + '>' + (st === 'effect' ? 'in effect' : st) + '</span>';
    }).join('');
    return '<div class="cmdl' + (bad ? ' bad' : '') + '" title="' + esc(c.stage === 'failed' ? 'Refused: ' + (c.why || 'no reason given') : c.stage === 'late' ? 'Sent ' + c.age + ' s ago; the vehicle has not reached the expected state' : 'Last command') + '">' +
      '<b class="mono">' + esc(c.label) + '</b>' + marks + (c.stage === 'failed' ? '<em>refused</em>' : c.stage === 'late' ? '<em>not in effect</em>' : '') + '</div>';
  }

  // the arrow icon is replaced on every update, so Leaflet never sees mouseout: close hover boxes by pointer position
  map.on('mousemove', function (e) {
    var t = e.originalEvent && e.originalEvent.target;
    var on = t && t.closest ? t.closest('.leaflet-marker-icon') : null;
    Object.keys(vehMarkers).forEach(function (k) {
      var m = vehMarkers[k];
      if (!m || !m.arrow) return;
      var el = m.arrow.getElement();
      if (el && el === on) { if (!m.arrow.isTooltipOpen()) m.arrow.openTooltip(); }
      else if (m.arrow.isTooltipOpen()) m.arrow.closeTooltip();
    });
  });
  map.on('mouseout', function () { Object.keys(vehMarkers).forEach(function (k) { var m = vehMarkers[k]; if (m && m.arrow && m.arrow.isTooltipOpen()) m.arrow.closeTooltip(); }); });

  function vehTip(v) {
    var r = [['TASK', v.task ? esc(v.task.text) : '--'], ['MODE', esc((v.mode || '--').toUpperCase()) + (v.paused ? ' · PAUSED' : '')], ['ALT', U.a(v.alt) + ' rel'], ['SPEED', U.s(v.gs || 0)],
      ['HEADING', pad3(v.hdg) + '°'], ['STATE', v.armed ? 'ARMED' : 'DISARMED']];
    return '<b>' + esc(v.name) + '</b>' + (v.roleName ? ' <span class="muted">' + esc(v.roleName) + '</span>' : '') +
      '<div class="vtg">' + r.map(function (x) { return '<i>' + x[0] + '</i><span class="mono">' + x[1] + '</span>'; }).join('') + '</div>';
  }

  // ---------------------------------------------------------------- vehicle trails (page-side, from the 4 Hz state)
  var lyrTrail = L.layerGroup().addTo(map), trails = {};
  var TRAIL_MIN = Math.max(1, Math.min(120, +store('opsgcs.trail.min') || 15)), TRAIL_MS = TRAIL_MIN * 60000, TRAIL_MAX = 8000;
  function trailLabel() { $('trail-status').textContent = 'Last ' + TRAIL_MIN + ' min of each track'; }
  trailLabel();
  S.trail = store('opsgcs.trail') !== '0';
  function trailAdd(v, now) {
    var t = trails[v.key];
    if (!t) t = trails[v.key] = { pts: [], line: L.polyline([], { weight: 2.5, opacity: .85, interactive: false, className: 'trail' }).addTo(lyrTrail) };
    var last = t.pts[t.pts.length - 1];
    // a point when the vehicle moved 3 m or 2 s passed; jumps over 5 km (new link, SITL restart) start afresh
    if (last) {
      var d = map.distance([last[0], last[1]], [v.lat, v.lon]);
      if (d > 5000) t.pts = [];
      else if (d < 3 && now - last[2] < 2000) return;
    }
    t.pts.push([v.lat, v.lon, now]);
    while (t.pts.length > TRAIL_MAX || (t.pts.length && now - t.pts[0][2] > TRAIL_MS)) t.pts.shift();
  }
  function renderTrails(st) {
    var now = Date.now(), seen = {};
    (st.vehicles || []).forEach(function (v) {
      if (!v.hasPos) return;
      seen[v.key] = true;
      trailAdd(v, now);
      var t = trails[v.key];
      t.line.setStyle({ color: v.active ? '#E0A832' : '#8FB3D9' });
      t.line.setLatLngs(S.trail ? t.pts.map(function (p) { return [p[0], p[1]]; }) : []);
    });
    Object.keys(trails).forEach(function (k) { if (!seen[k]) { lyrTrail.removeLayer(trails[k].line); delete trails[k]; } });
    $('t-trail').classList.toggle('on', S.trail);
    $('t-trail').setAttribute('aria-pressed', S.trail);
  }
  // PREFERENCES sets how far back trails reach
  function setTrailMin(m) { TRAIL_MIN = Math.max(1, Math.min(120, m)); TRAIL_MS = TRAIL_MIN * 60000; store('opsgcs.trail.min', String(TRAIL_MIN)); trailLabel(); if (S.st) renderTrails(S.st); }
  $('trail-clear').onclick = function (e) {
    e.stopPropagation();
    Object.keys(trails).forEach(function (k) { trails[k].pts = []; trails[k].line.setLatLngs([]); });
    toast('Trails cleared: they start again from now', 2500);
  };
  $('t-trail').onclick = function () { S.trail = !S.trail; store('opsgcs.trail', S.trail ? '1' : '0'); if (S.st) renderTrails(S.st); };

  function renderVehicles(st) {
    applyOrient(st);   // before the icons, so their heading arrows use this tick's bearing
    renderTrails(st);
    var seen = {};
    (st.vehicles || []).forEach(function (v) {
      if (!v.hasPos) return;
      seen[v.key] = true;
      var m = vehMarkers[v.key];
      if (!m) {
        m = vehMarkers[v.key] = {
          arrow: L.marker([v.lat, v.lon], { icon: vehIcon(v), interactive: true, zIndexOffset: 1000 }).addTo(lyrVeh),
          label: L.marker([v.lat, v.lon], { icon: calloutIcon(v), interactive: false, zIndexOffset: 900 }).addTo(lyrVeh),
          home: null
        };
        m.arrow.bindTooltip('', { direction: 'top', offset: [0, -14], className: 'vtip', opacity: 1 });
        m.arrow.on('click', function (ev) { var oe = ev.originalEvent || {}; pick(m.v.key, !!(oe.ctrlKey || oe.metaKey), true); });
      }
      m.v = v;
      m.arrow.setLatLng([v.lat, v.lon]).setIcon(vehIcon(v));
      m.arrow.setTooltipContent(vehTip(v));
      m.label.setLatLng([v.lat, v.lon]).setIcon(calloutIcon(v));
      var dim = VL.fade && !v.active && (st.vehicles || []).length > 1;
      m.arrow.setOpacity(dim ? 0.4 : 1); m.label.setOpacity(dim ? 0.4 : 1);
      if (v.home) {
        if (!m.home) m.home = L.circleMarker([v.home.lat, v.home.lon], { radius: 7, color: '#05080C', weight: 2, fillColor: '#3FB96E', fillOpacity: 1 }).addTo(lyrVeh);
        else m.home.setLatLng([v.home.lat, v.home.lon]);
      }
    });
    Object.keys(vehMarkers).forEach(function (k) {
      if (!seen[k]) {
        var m = vehMarkers[k];
        lyrVeh.removeLayer(m.arrow); lyrVeh.removeLayer(m.label); if (m.home) lyrVeh.removeLayer(m.home);
        delete vehMarkers[k];
      }
    });
    renderLines(st);
    renderTraffic(st);
    var a = active(st);
    if (a && a.hasPos && S.follow) map.panTo([a.lat, a.lon], { animate: false });
    if (!S.fitted && a && a.hasPos) { S.fitted = true; fitAll(); }
  }

  // ---------------------------------------------------------------- vehicle lines (PREFERENCES · VEHICLES ON THE MAP)
  var VL = { cog: true, nav: true, turn: false, sec: 60, fade: false };
  try { var svl = JSON.parse(store('opsgcs.vlines') || 'null'); if (svl) Object.keys(VL).forEach(function (k) { if (svl[k] != null) VL[k] = svl[k]; }); } catch (e) { /* defaults */ }
  function dest(lat, lon, brg, d) {
    var R = 6371000, b = brg * Math.PI / 180, p1 = lat * Math.PI / 180, l1 = lon * Math.PI / 180, dr = d / R;
    var p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(b));
    var l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
    return [p2 * 180 / Math.PI, l2 * 180 / Math.PI];
  }
  function renderLines(st) {
    lyrLines.clearLayers();
    (st.vehicles || []).forEach(function (v) {
      if (!v.hasPos || !v.connected) return;
      var dim = VL.fade && !v.active && (st.vehicles || []).length > 1, op = dim ? 0.35 : 0.9;
      if (VL.cog && v.gs > 1) {
        var L1 = Math.max(150, v.gs * VL.sec);
        L.polyline([[v.lat, v.lon], dest(v.lat, v.lon, v.cog != null ? v.cog : v.hdg, L1)], { color: '#F4F6F8', weight: 1.6, opacity: op, dashArray: '2 6', interactive: false }).addTo(lyrLines);
      }
      var navModes = /AUTO|GUIDED|RTL|LOITER|CIRCLE|QRTL|SMART_RTL/i;
      // where the autopilot is going: bearing to its target (NAV_CONTROLLER_OUTPUT target_bearing) and wp_dist
      var brg = v.tgtBrg != null ? v.tgtBrg : v.navBrg;
      var tgt = v.wpDist > 0 && brg != null ? dest(v.lat, v.lon, brg, v.wpDist) : null;
      if (VL.nav && tgt && v.wpDist > 5 && navModes.test(v.mode || ''))
        L.polyline([[v.lat, v.lon], tgt], { color: '#E0A832', weight: 1.6, opacity: op, dashArray: '8 6', interactive: false }).addTo(lyrLines);
      drawOrbit(v, tgt, op);
      if (VL.turn && v.vclass !== 'Rover' && Math.abs(v.roll || 0) > 3 && v.gs > 3) {
        var r = v.gs * v.gs / (9.81 * Math.tan(Math.abs(v.roll) * Math.PI / 180));
        if (r < 20000) L.circle(dest(v.lat, v.lon, (v.cog != null ? v.cog : v.hdg) + (v.roll > 0 ? 90 : -90), r), { radius: r, color: '#8FD3FF', weight: 1.2, opacity: op * 0.8, fill: false, dashArray: '4 6', interactive: false }).addTo(lyrLines);
      }
    });
  }
  // ---------------------------------------------------------------- the orbit a vehicle is flying, drawn while it flies it
  // Plane: LOITER and GUIDED circle the autopilot's own target point at the loiter radius (WP_LOITER_RAD), so the
  // centre comes from the vehicle, not from what was sent. Copter CIRCLE: the centre this GCS sent with ORBIT.
  var ORB = {};
  function orbitSent(key, lat, lon, r) { ORB[key] = { lat: lat, lon: lon, r: r, t: Date.now() }; }
  function drawOrbit(v, tgt, op) {
    if (!v.inAir) return;
    var mode = String(v.mode || '').toUpperCase(), kind = v.task && v.task.kind, c = null;
    var r = v.settings && v.settings.orbitRadius;
    if (v.vclass === 'Plane' && /^(LOITER|GUIDED)$/.test(mode)) c = tgt;
    else if (mode === 'CIRCLE' && ORB[v.key]) { c = [ORB[v.key].lat, ORB[v.key].lon]; r = ORB[v.key].r || r; }
    else if (kind === 'Orbiting' && ORB[v.key]) { c = [ORB[v.key].lat, ORB[v.key].lon]; r = ORB[v.key].r || r; }
    if (!c || !(r > 0)) return;
    var col = '#8FD3FF', far = map.distance([v.lat, v.lon], c) > r * 1.3;
    L.circle(c, { radius: r, color: col, weight: 2.2, opacity: op, dashArray: '10 7', fill: true, fillColor: col, fillOpacity: 0.05, interactive: false }).addTo(lyrLines);
    L.circleMarker(c, { radius: 4, color: col, weight: 2, fillColor: '#05080C', fillOpacity: 1, opacity: op, interactive: false })
      .bindTooltip((mode === 'LOITER' ? 'HOLD' : 'ORBIT') + ' · ' + esc(v.name) + ' · r ' + U.a(r) + (far ? ' · on the way' : ''), { permanent: true, direction: 'right', offset: [8, 0], className: 'orbtip' })
      .addTo(lyrLines);
  }
  function setVlines(o) { VL = o; store('opsgcs.vlines', JSON.stringify(VL)); if (S.st) renderVehicles(S.st); }

  // ---------------------------------------------------------------- ADS-B traffic (PREFERENCES · ADS-B TRAFFIC)
  var trafMk = {};
  function trafIcon(t) {
    var col = t.thr >= 2 ? '#E5484D' : t.thr === 1 ? '#F2C46D' : '#DCE3EA';
    var lbl = (t.cs || t.id) + ' · ' + (U.aL() === 'ft' ? 'FL' + String(Math.round(t.alt * 3.28084 / 100)).padStart(3, '0') : U.a(t.alt));
    return L.divIcon({ className: '', iconSize: [0, 0], html:
      '<div class="adsbmk"><svg width="20" height="20" viewBox="-10 -10 20 20" style="transform:rotate(' + ((t.hdg || 0) + bearing()) + 'deg)"><path d="M0 -9 L1.6 -3 L8 1 L8 3 L1.6 1 L1.2 6 L3.5 8 L3.5 9 L0 8 L-3.5 9 L-3.5 8 L-1.2 6 L-1.6 1 L-8 3 L-8 1 L-1.6 -3Z" fill="' + col + '" stroke="#05080C" stroke-width=".8"/></svg>' +
      '<span>' + esc(lbl) + '</span></div>' });
  }
  function renderTraffic(st) {
    var list = st.traffic || [], seen = {};
    list.forEach(function (t) {
      seen[t.id] = 1;
      var mk = trafMk[t.id];
      if (!mk) mk = trafMk[t.id] = L.marker([t.lat, t.lon], { interactive: false, keyboard: false, zIndexOffset: 500 }).addTo(lyrTraffic);
      mk.setLatLng([t.lat, t.lon]).setIcon(trafIcon(t)).setOpacity(t.age > 20 ? 0.45 : 1);
    });
    Object.keys(trafMk).forEach(function (k) { if (!seen[k]) { lyrTraffic.removeLayer(trafMk[k]); delete trafMk[k]; } });
    $('legend').classList.toggle('adsb', list.length > 0);
  }

  // ---------------------------------------------------------------- MSN (map tools, 17 Dec): every vehicle's mission
  // Off: FLY draws the focused vehicle's mission only. On: the others too, each in its vehicle's own colour (the one the
  // fleet survey uses), on FLY and on PLAN. The host sends the routes only while it is on.
  var FCOL = ['#C8F04B', '#5BC8F5', '#FF9F5B', '#D69BFF', '#5FE0B0', '#FF8FB1', '#FFE27A', '#9FB4FF'];
  function vehColor(key) {
    var i = ((S.st && S.st.vehicles) || []).filter(function (v) { return v.connected; }).map(function (v) { return v.key; }).indexOf(key);
    return FCOL[Math.max(0, i) % FCOL.length];
  }
  var lyrAll = L.layerGroup().addTo(map), allSig = '';
  S.msn = false; S.routes = null;
  function renderAllRoutes(force) {
    var a = active(S.st), inPlan = S.screen === 'PLAN' && Ops.planParts ? Ops.planParts() : [];
    var list = S.msn && S.routes ? S.routes.list.filter(function (r) { return !(a && r.key === a.key) && inPlan.indexOf(r.key) < 0 && r.pts.length > 1; }) : [];
    var sig = list.map(function (r) { return r.key + r.name + vehColor(r.key); }).join() + '|' + (S.routes ? S.routes.ver : 0);
    if (sig === allSig && !force) return;
    allSig = sig;
    lyrAll.clearLayers();
    list.forEach(function (r) {
      var c = vehColor(r.key);
      L.polyline(r.pts, { color: '#0B1017', weight: 4, opacity: .45, interactive: false }).addTo(lyrAll);
      L.polyline(r.pts, { color: c, weight: 2, opacity: .9, interactive: false }).addTo(lyrAll);
      // named at its first point away from home, where the routes have parted
      L.marker(r.pts[Math.min(r.pts.length - 1, 3)], { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="svflag" style="border-color:' + c + '">' + esc(r.name) + '</div>' }) }).addTo(lyrAll);
    });
  }
  $('msn').addEventListener('click', function () {
    S.msn = !S.msn;
    if (!S.msn) S.routes = null;
    S.msnSay = S.msn;
    this.classList.toggle('on', S.msn); this.setAttribute('aria-pressed', S.msn ? 'true' : 'false');
    send({ type: 'routes', on: S.msn });
    renderAllRoutes(true);
    if (!S.msn) toast('Missions: the selected vehicle only', 2500);
  });
  function takeRoutes(s) {
    if (s.routes && S.msn) {
      S.routes = s.routes;
      if (S.msnSay) {
        S.msnSay = false;
        var have = s.routes.list.filter(function (r) { return r.pts.length > 1; }), un = s.routes.list.filter(function (r) { return r.unread; });
        toast((have.length ? 'Missions of ' + have.map(function (r) { return r.name; }).join(', ') : 'No vehicle has a mission') +
          (un.length ? ' · not read yet: ' + un.map(function (r) { return r.name; }).join(', ') + ' (PLAN · Read)' : ''), 5000);
      }
    }
    renderAllRoutes();
  }

  var routeSig = '';
  function renderRoute(m, cur) {
    var sig = (m ? m.ver : 'none') + '/' + cur;
    if (sig === routeSig) return;
    routeSig = sig;
    lyrRoute.clearLayers();
    if (!m || !m.items || !m.items.length) return;
    var pts = m.items.filter(function (w) { return w.nav && (w.lat || w.lon); });
    if (pts.length > 1) L.polyline(pts.map(function (w) { return [w.lat, w.lon]; }), { color: '#E0A832', weight: 2.5, opacity: .95, interactive: false }).addTo(lyrRoute);
    pts.forEach(function (w) {
      if (w.seq === 0) return;
      // ETA on hover (14 Dec): worked out when the label opens, from the live state
      L.marker([w.lat, w.lon], {
        interactive: true, bubblingMouseEvents: true, keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: '<div class="wpnum' + (w.seq === cur ? ' cur' : '') + '">' + w.seq + '</div>' })
      }).bindTooltip(function () { return Ops.etaFor ? Ops.etaFor(w.seq) : 'WP ' + w.seq; }, { direction: 'top', offset: [0, -10], className: 'ptip eta' }).addTo(lyrRoute);
    });
  }

  // ---------------------------------------------------------------- layers
  $('t-vs').onclick = function () { send({ type: 'layers', viewshed: !st().layers.viewshed }); };
  $('t-wx').onclick = function () { send({ type: 'layers', weather: !st().layers.weather }); };
  document.querySelectorAll('#vs-src button').forEach(function (b) {
    b.onclick = function () { send({ type: 'layers', source: b.dataset.src }); };
  });
  function st() { return S.st || { layers: {} }; }
  function renderLayerSummary() {
    // header: active overlays only (the basemap name is in BASEMAP below); a failing basemap still shows
    $('layers-sum').textContent = (S.baseErr ? ['Basemap not loading'] : []).concat(S.layerOn || []).join(' · ');
    $('layers-sum').classList.toggle('lv-caution', !!S.baseErr);
  }

  function renderLayers(s) {
    var l = s.layers || {};
    $('t-vs').classList.toggle('on', !!l.viewshed);
    $('camfov').classList.toggle('on', !!l.camera); $('camfov').setAttribute('aria-pressed', l.camera ? 'true' : 'false');
    $('t-vs').classList.toggle('overridden', !!l.camera);
    $('t-wx').classList.toggle('on', !!l.weather);
    $('vs-src').classList.toggle('off', !l.viewshed);
    document.querySelectorAll('#vs-src button').forEach(function (b) { b.classList.toggle('on', b.dataset.src === l.source); });
    $('vs-status').textContent = l.viewshed ? (l.vsStatus || 'Computing…') : 'Off';
    S.layerOn = [];
    if (l.viewshed) S.layerOn.push('Viewshed');
    if (l.weather) S.layerOn.push('Weather');
    renderLayerSummary();
    $('legend').classList.toggle('vs', !!l.viewshed);
    $('legend').classList.toggle('wx', !!l.weather);

    if (s.viewshed && s.viewshed.ver !== S.vsVer) {
      S.vsVer = s.viewshed.ver;
      if (vsOverlay) { map.removeLayer(vsOverlay); vsOverlay = null; }
      if (s.viewshed.png) {
        var b = s.viewshed.bounds;
        vsOverlay = L.imageOverlay('data:image/png;base64,' + s.viewshed.png, [[b.s, b.w], [b.n, b.e]], { className: 'vs', interactive: false }).addTo(map);
      }
    }
    if (!l.viewshed && vsOverlay) { map.removeLayer(vsOverlay); vsOverlay = null; S.vsVer = -1; }

    // camera footprints (CAM): one per selected vehicle, the focused one when fewer than two are selected (15 Dec)
    if (s.camView && s.camView.ver !== S.camVer) {
      S.camVer = s.camView.ver;
      camOverlays.forEach(function (o) { map.removeLayer(o); });
      camOverlays = [];
      var views = (s.camView.views || []).filter(function (x) { return x.png; });
      S.camViews = {};
      views.forEach(function (cv) {
        S.camViews[cv.key] = cv;
        var cb = cv.bounds;
        camOverlays.push(L.imageOverlay('data:image/png;base64,' + cv.png, [[cb.s, cb.w], [cb.n, cb.e]], { className: 'vs camvs', interactive: false }).addTo(map));
      });
      if (views.length) {
        var fovs = views.map(function (cv) { return Math.round(cv.fov) + '°'; }).filter(function (f, i, a) { return a.indexOf(f) === i; });
        var dflt = views.some(function (cv) { return !cv.specs; });
        $('cam-leg').textContent = 'Camera view' + (views.length > 1 ? ' × ' + views.length : '') + ' · ' + fovs.join('/') + ' FOV' + (dflt ? ' (default)' : '');
        $('legend').title = dflt ? 'A camera footprint uses a stand-in field of view until the real camera specs are entered (PREFERENCES · Camera, or the vehicle\'s FLEET role).' : '';
      }
      $('legend').classList.toggle('cam', !!views.length);
    }

    if (!l.weather) { lyrWx.clearLayers(); $('wxcard').hidden = true; S.wxVer = -1; return; }
    $('wxcard').hidden = false;
    if (s.weather && s.weather.ver !== S.wxVer) {
      S.wxVer = s.weather.ver;
      drawWeather(s.weather);
    }
    renderWxCard(s.weather, active(s));
  }

  function barbSvg(dir, kt) {
    var k = Math.round(Math.max(0, kt) / 5) * 5, pen = Math.floor(k / 50); k -= pen * 50;
    var full = Math.floor(k / 10); k -= full * 10; var half = k >= 5 ? 1 : 0;
    if (pen + full + half === 0) return '<svg width="20" height="20" viewBox="-10 -10 20 20"><circle r="5" fill="none" stroke="#E6EAF0" stroke-width="2"/></svg>';
    var p = '', y = -30;
    for (var i = 0; i < pen; i++) { p += '<path d="M0 ' + y + ' L12 ' + (y + 4) + ' L0 ' + (y + 8) + 'Z" fill="#E6EAF0"/>'; y += 10; }
    for (i = 0; i < full; i++) { p += '<line x1="0" y1="' + y + '" x2="12" y2="' + (y - 4) + '"/>'; y += 5; }
    if (half) { if (pen + full === 0) y += 5; p += '<line x1="0" y1="' + y + '" x2="6" y2="' + (y - 2) + '"/>'; }
    return '<svg width="80" height="80" viewBox="-40 -40 80 80" style="overflow:visible"><g transform="rotate(' + dir + ')" stroke="#E6EAF0" stroke-width="2" stroke-linecap="round" style="filter:drop-shadow(0 0 1.5px #000)">' +
      '<line x1="0" y1="0" x2="0" y2="-30"/>' + p + '<circle r="2.5" fill="#E6EAF0" stroke="none"/></g></svg>';
  }

  function drawWeather(w) {
    lyrWx.clearLayers();
    var dLat = w.cellLat / 2, dLon = w.cellLon / 2;
    (w.grid || []).forEach(function (g) {
      var a = g.precip >= 5 ? .6 : g.precip >= 2 ? .45 : g.precip >= .5 ? .32 : g.precip >= .1 ? .18 : 0;
      if (a > 0) L.rectangle([[g.lat - dLat, g.lon - dLon], [g.lat + dLat, g.lon + dLon]], { stroke: false, fillColor: '#9B7BDE', fillOpacity: a, interactive: false }).addTo(lyrWx);
      if (g.windKt != null && g.windDir != null)
        L.marker([g.lat, g.lon], { interactive: false, rotateWithView: true, icon: L.divIcon({ className: '', iconSize: [80, 80], iconAnchor: [40, 40], html: barbSvg(g.windDir, g.windKt) }) }).addTo(lyrWx);
    });
  }

  function renderWxCard(w, v) {
    var ageEl = $('wx-age');
    if (!w) { ageEl.textContent = 'fetching…'; ageEl.className = 'sum'; $('wx-body').innerHTML = ''; return; }
    var age = (Date.now() - Date.parse(w.fetched)) / 60000;
    var rows = w.lines || [];
    ageEl.textContent = age < 1 ? 'updated just now' : 'updated ' + Math.round(age) + ' min ago';
    ageEl.className = 'sum' + (age > (w.staleMin || 30) ? ' lv-caution' : '') + (w.alert ? ' lv-caution' : '');
    var here = wxHere();
    var html =
      '<div class="grid">' + rows.map(function (r) { return '<span class="k">' + esc(r[0]) + '</span><span>' + esc(r[1]) + '</span>'; }).join('') + '</div>' +
      (w.alert ? '<div class="alert">' + esc(w.alert) + '</div>' : '') +
      (w.errors ? '<div class="err">' + esc(w.errors) + '</div>' : '') +
      '<div class="wx-for">For ' + (w.centerLat != null ? w.centerLat.toFixed(4) + ', ' + w.centerLon.toFixed(4) : '--') +
        (w.pinned ? ' <b>(pinned)</b>' : (v && v.hasPos ? ' (vehicle)' : '')) + '</div>' +
      '<div class="wx-btns"><button class="pbtn sm" data-wx="here">Update for ' + esc(here.label) + '</button>' +
        (w.pinned ? '<button class="pbtn sm" data-wx="follow">Follow vehicle</button>' : '') + '</div>' +
      '<div class="src">Model: Open-Meteo.com (CC BY 4.0) · METAR: aviationweather.gov</div>';
    setHtml($('wx-body'), html);
  }
  /** Where "Update" puts the weather: the PLAN home if set, else the middle of the map. */
  function wxHere() {
    var h = S.screen === 'PLAN' && Ops.planHome ? Ops.planHome() : null;
    if (h) return { lat: h.lat, lon: h.lon, label: 'PLAN home' };
    var c = map.getCenter();
    return { lat: c.lat, lon: c.lng, label: 'map centre' };
  }
  $('wx-body').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-wx]');
    if (!b) return;
    if (b.dataset.wx === 'follow') send({ type: 'weatherRefresh', follow: true });
    else { var h = wxHere(); send({ type: 'weatherRefresh', lat: h.lat, lon: h.lon }); }
    toast(b.dataset.wx === 'follow' ? 'Weather follows the vehicle again.' : 'Fetching weather for ' + wxHere().label + '\u2026');
  });
  function pad3(n) { n = Math.round(n || 0); return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }

  // ---------------------------------------------------------------- right column
  (function ladder() {
    var g = $('ladder'), h = '';
    for (var p = -30; p <= 30; p += 10) {
      if (!p) continue;
      var y = 75 - p * 2, w = p % 20 === 0 ? 50 : 30;
      h += '<line x1="' + (136 - w / 2) + '" y1="' + y + '" x2="' + (136 + w / 2) + '" y2="' + y + '"/>';
    }
    g.innerHTML = h;
  })();

  function renderAttitude(v) {
    $('att-title').textContent = 'ATTITUDE' + (v ? ' · ' + v.name : '');
    var roll = v ? v.roll : 0, pitch = v ? v.pitch : 0;
    $('horizon').setAttribute('transform', 'rotate(' + (-roll) + ' 136 75) translate(0 ' + (Math.max(-40, Math.min(40, pitch)) * 2) + ')');
    $('h-gs').textContent = 'GS ' + (v ? U.sN(v.gs).toFixed(1) : '--') + ' ' + U.sL();
    $('h-alt').textContent = 'ALT ' + (v ? U.aR(v.alt) : '--') + ' ' + U.aL();
    $('h-hdg').textContent = 'HDG ' + (v ? pad3(v.hdg) + '°' : '--');
    hdgTape(v ? v.hdg : null);
    $('h-vs').textContent = 'VS ' + (v ? U.vs(v.vs) : '--') + ' ' + U.vsL();
  }

  // heading tape across the top of the HUD: 2 px per degree, ticks every 10°, numbers every 30°, N/E/S/W
  function hdgTape(h) {
    var g = $('htape');
    if (h === null || h === undefined) { g.innerHTML = ''; $('h-hbox').textContent = '---'; return; }
    var out = '', c = 136, k = 2;
    for (var d = Math.floor((h - 34) / 10) * 10; d <= h + 34; d += 10) {
      var x = c + (d - h) * k, n = ((d % 360) + 360) % 360, big = n % 30 === 0;
      out += '<line x1="' + x.toFixed(1) + '" y1="' + (big ? 30 : 33) + '" x2="' + x.toFixed(1) + '" y2="38"/>';
      if (big && Math.abs(d - h) > 9) out += '<text x="' + x.toFixed(1) + '" y="27" text-anchor="middle">' + ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[n] || String(n / 10).padStart(2, '0')) + '</text>';
    }
    g.innerHTML = out;
    $('h-hbox').textContent = pad3(h) + '°';
  }

  var cmdSig = '';
  function renderCommands(s, v) {
    var tg = targets(s);
    $('cmd-title').textContent = tg.length > 1 ? 'ACTIONS · SELECTED ' + tg.length : 'ACTIONS · ' + (v && v.connected ? v.name : 'NO VEHICLE');
    $('cmd-title').classList.toggle('multi', tg.length > 1);
    var who = $('acts-who'), whoTxt = tg.length > 1 ? tg.map(function (x) { return x.name; }).join(' · ') : '';
    who.hidden = tg.length < 2;
    if (who.dataset.t !== whoTxt) { who.dataset.t = whoTxt; who.innerHTML = 'Every action below goes to <b>' + esc(whoTxt) + '</b>. Each is checked on its own.'; }
    var cmds = (v && v.connected && s.commands) || [];
    var sig = JSON.stringify(cmds) + (v ? v.key : '') + '|' + setKeys().length;
    if (sig === cmdSig) return;
    cmdSig = sig;
    // the main modes are on the map's mode bar; here only the full list
    var nset = setKeys().length;
    var list = [{ label: nset > 1 ? 'Change mode… · ' + nset + ' vehicles' : 'Change mode…', mode: '__menu' }];
    $('cmds').innerHTML = list.map(function (c, i) {
      return '<button data-i="' + i + '"' + (c.caution ? ' class="caution"' : '') + (v && v.connected ? '' : ' disabled') + '>' + esc(c.label) + '</button>';
    }).join('');
    $('cmds').querySelectorAll('button').forEach(function (b) {
      b.onclick = function (e) {
        var c = list[+b.dataset.i];
        if (c.mode === '__menu') showModeMenu(e.clientX, e.clientY);
        else confirmCommand(c.label, c.mode);
      };
    });
  }

  // ---------------------------------------------------------------- mode bar (FLY map, bottom right)
  // Main modes by vehicle class, by operator name. Press and hold 1.5 s on the button itself; release early cancels.
  // PAUSE stops the selected vehicle's mission (AUTO) or GO TO (GUIDED) where it is; RESUME carries on from there.
  // The host sends DO_PAUSE_CONTINUE, or, if the autopilot refuses it, a hold mode (see HoldLogic). HOLD pauses
  // every armed vehicle that is in a mission or a GO TO. Only modes the vehicle offers appear.
  var MODEBAR = {
    Plane: [['MISSION', 'AUTO'], ['RETURN', 'RTL', 1], ['LAND', 'QLAND', 1]],
    Copter: [['MISSION', 'AUTO'], ['CIRCLE', 'CIRCLE'], ['RETURN', 'RTL', 1], ['LAND', 'LAND', 1]],
    Rover: [['MISSION', 'AUTO'], ['RETURN', 'RTL', 1]]
  };
  // mode bar button → commands.json verb (when the host sends the verbs). MISSION means START on the ground and
  // CONTINUE otherwise.
  function verbFor(label, v) {
    var V = v.verbs;
    if (!V) return null;
    if (label === 'MISSION') return V.start && V.start.ok ? 'start' : V['continue'] ? 'continue' : null;
    var k = { RETURN: 'return', LAND: 'land', CIRCLE: 'circle' }[label];
    return k && V[k] ? k : null;
  }
  function pauseBtn(v) {
    if (v.verbs && v.verbs.hold && v.verbs['continue']) {
      var c = v.verbs['continue'], h = v.verbs.hold;
      if (v.paused) return '<button data-verb="continue" data-label="RESUME" class="pause on"' + (c.ok ? '' : ' disabled') + ' title="' + esc(c.ok ? 'Press and hold 1.5 s: CONTINUE → ' + v.name + '. Sends: ' + c.sends : 'CONTINUE ' + c.why) + '">RESUME<small>paused ' + fmtDur(v.paused.min * 60) + '</small><i></i></button>';
      return '<button data-verb="hold" data-label="PAUSE" class="pause"' + (h.ok ? '' : ' disabled') + ' title="' + esc(h.ok ? 'Press and hold 1.5 s: HOLD → ' + v.name + '. Sends: ' + h.sends : 'HOLD ' + h.why) + '">PAUSE<small>' + (v.task && /^GOING/.test(v.task.text) ? 'go to' : 'mission') + '</small><i></i></button>';
    }
    var cur = String(v.mode || '').toUpperCase();
    if (v.paused) return '<button data-cmd="resume" data-label="RESUME" class="pause on" title="Press and hold 1.5 s: ' + esc(v.name) + ' carries on with the ' + (v.paused.prev === 'AUTO' ? 'mission' : 'GO TO') + '. Held by ' + esc(v.paused.how) + '">RESUME<small>paused ' + fmtDur(v.paused.min * 60) + '</small><i></i></button>';
    if (!v.armed || (cur !== 'AUTO' && cur !== 'GUIDED')) return '<button class="pause" disabled title="PAUSE works in MISSION (AUTO) or GO TO (GUIDED)">PAUSE<small>mission · go to</small><i></i></button>';
    return '<button data-cmd="pause" data-label="PAUSE" class="pause" title="Press and hold 1.5 s: ' + esc(v.name) + ' stops its ' + (cur === 'AUTO' ? 'mission' : 'GO TO') + ' and holds here. RESUME carries on">PAUSE<small>' + (cur === 'AUTO' ? 'mission' : 'go to') + '</small><i></i></button>';
  }
  var mbSig = '', mbHold = null;
  // ---------------------------------------------------------------- VERB BAR (phase 3): operational verbs for the selected
  // vehicle, from commands.json. Groups: mission · hold · reposition (map point) · recover · fleet. Verbs not valid
  // from the present task state are greyed with the reason; verbs not offered for the vehicle type are left out.
  // Press and hold 1.5 s sends; GO TO / ORBIT AT / LOOK AT arm a map pick (press and hold the point) instead.
  var PICK = { 'goto': 'GO TO', orbit: 'ORBIT AT', lookAt: 'LOOK AT' };
  function vbBtn(v, verb, label, small, extra) {
    var d = v.verbs[verb];
    if (!d || (d.why && /^not offered/.test(d.why))) return '';
    var tip = d.ok ? 'Press and hold 1.5 s: ' + d.label + ' → ' + v.name + '. Sends: ' + d.sends : d.label + ' ' + d.why;
    return '<button data-verb="' + verb + '" data-label="' + esc(label) + '"' + (extra || '') + (d.ok ? '' : ' disabled') + ' title="' + esc(tip) + '">' + esc(label) + '<small>' + esc(small) + '</small><i></i></button>';
  }
  function vbPick(v, verb, small) {
    var d = v.verbs[verb];
    if (!d || (d.why && /^not offered/.test(d.why))) return '';
    var on = GO.on && GO.verb === verb;
    var tip = d.ok ? 'Click, then press and hold a map point 1.5 s' + (verb === 'lookAt' ? '' : ' (red: ground too high at the present altitude)') + (verb === 'goto' ? '' : ', or pick a target') + '. Sends: ' + d.sends : d.label + ' ' + d.why;
    return '<button class="goto' + (on ? ' on' : '') + '" data-pick="' + verb + '"' + (d.ok ? '' : ' disabled') + ' title="' + esc(tip) + '">' + PICK[verb] + '<small>' + esc(on ? 'hold on map' : small) + '</small></button>';
  }
  // the command set as one vehicle-like object: a verb is ok when it is ok for at least one; the tooltip lists each
  function setVerbs(vs) {
    var o = {};
    vs.forEach(function (x) {
      Object.keys(x.verbs || {}).forEach(function (k) {
        var d = x.verbs[k], m = o[k] = o[k] || { ok: false, label: d.label, lines: [], n: 0, offered: false };
        if (d.ok) { m.ok = true; m.n++; }
        if (!(d.why && /^not offered/.test(d.why))) m.offered = true;
        m.lines.push(x.name + ': ' + (d.ok ? d.sends : d.why));
      });
    });
    Object.keys(o).forEach(function (k) {
      var m = o[k];
      if (!m.offered) { m.why = 'not offered for these vehicles'; return; }
      m.sends = m.n + '/' + vs.length + ' vehicles · ' + m.lines.join(' · ');
      if (!m.ok) m.why = 'for none of them: ' + m.lines.join(' · ');
    });
    // ORBIT on a selection: one centre, each vehicle on its own ring (orbitMulti), so they are not on one circle
    return o;
  }
  function renderVerbBar(s, v) {
    var set = setKeys(), many = set.length > 1;
    if (many) {
      var vs = (s.vehicles || []).filter(function (x) { return set.indexOf(x.key) >= 0; });
      v = { key: v.key, name: vs.length + ' vehicles', connected: true, verbs: setVerbs(vs), set: vs, vclass: 'Set', task: null, wpCount: 0 };
    }
    var bar = $('modebar'), V = v.verbs;
    var vsig = Object.keys(V).map(function (k) { return k + (V[k].ok ? 1 : 0); }).join('');
    var sig = 'vb|' + v.key + '|' + vsig + '|' + (v.task ? v.task.text : '') + '|' + GO.on + GO.verb + '|' + (s.vehicles || []).length + '|' + (v.paused ? Math.floor(v.paused.min) : '-') + '|' + set.join(',');
    bar.hidden = false;
    if (sig === mbSig || mbHold) return;
    mbSig = sig;
    var primary = V.start && V.start.ok ? vbBtn(v, 'start', 'START', 'mission') : vbBtn(v, 'continue', 'CONTINUE', v.paused ? 'paused ' + fmtDur(v.paused.min * 60) : 'mission', v.paused ? ' class="pause on"' : '');
    var more = !many && ((V.restart && !/^not offered/.test(V.restart.why || '')) || V.skip) ? '<button class="vbmore" id="vb-more" title="RESTART · SKIP TO WP">⋯</button>' : '';
    if (many) primary = V.start && V.start.ok ? vbBtn(v, 'start', 'START', 'staggered') : vbBtn(v, 'continue', 'CONTINUE', 'mission');
    // the mission is running (every one of them): say so, not a grey CONTINUE (15 Dec)
    var runs = many ? v.set : [v];
    if (!(V.start && V.start.ok) && !(V.continue && V.continue.ok) && runs.length && runs.every(function (x) { return missionAt(x); }))
      primary = '<button class="running" disabled title="' + esc(runs.map(function (x) { return x.name + ' ' + missionAt(x); }).join(' · ') + '. ORBIT or PAUSE leaves it; CONTINUE then picks it up') + '">MISSION RUNNING<small>' + esc(many ? runs.length + ' vehicles' : missionAt(v)) + '</small></button>';
    bar.innerHTML = (many ? '<div class="who set" title="' + esc(v.set.map(function (x) { return x.name; }).join(', ')) + '">SELECTED · ' + v.set.length + '<b>' + esc(v.set.map(function (x) { return x.name; }).join(' · ')) + '</b></div>'
      : '<div class="who">' + esc(v.name) + '<b>' + (v.task ? '<span class="tchip g-' + esc(v.task.group) + '">' + esc(v.task.text) + '</span>' : esc((v.mode || '').toUpperCase())) + '</b></div>') +
      '<div class="vbg">' + primary + more + '</div>' +
      '<div class="vbg">' + vbPick(v, 'orbit', 'point · target') + vbPick(v, 'lookAt', 'camera') + vbBtn(v, 'circle', 'CIRCLE', 'here') + '</div>' +
      '<div class="vbg">' + vbBtn(v, 'return', 'RETURN', 'home', ' class="caution"') + landAtBtn(v, many) + '</div>' +
      // HOLD, LOITER and LAND go to the selection, like every other button (17 Dec; they were HOLD ALL and LAND ALL).
      // The ALL chip in the fleet list makes them the whole fleet's.
      '<div class="vbg">' + vbBtn(v, 'hold', 'HOLD', many ? v.set.length + ' selected' : 'pause here', ' class="holdall"') + vbBtn(v, 'loiter', 'LOITER', 'circle here', ' class="holdall"') +
      vbBtn(v, 'land', 'LAND', many ? v.set.length + ' selected' : 'emergency', ' class="landall"') + '</div>';
  }
  // ⋯ : RESTART and SKIP TO WP, each behind the same hold
  $('modebar').addEventListener('click', function (e) {
    if (!e.target.closest('#vb-more')) return;
    var v = active(S.st);
    if (!v || !v.verbs) return;
    var pop = $('vb-pop'), r = e.target.closest('#vb-more').getBoundingClientRect();
    if (!pop.hidden) { pop.hidden = true; return; }     // ⋯ again closes it
    var R = v.verbs.restart, K = v.verbs.skip, items = Math.max(1, (v.wpCount || 2) - 1);
    pop.innerHTML = '<div class="hd">MISSION · ' + esc(v.name) + '</div>' +
      (R ? '<div class="vbrow"><span>Restart from WP 1</span><button class="vbh" data-verb="restart" data-label="RESTART"' + (R.ok ? '' : ' disabled') + ' title="' + esc(R.ok ? 'Sends: ' + R.sends : R.why) + '">RESTART<i></i></button></div>' : '') +
      (K ? '<div class="vbrow"><span>Skip to WP <input id="vb-wp" class="mono" type="number" min="1" max="' + items + '" value="' + Math.min(items, (v.wp || 0) + 1) + '"> of ' + items + '</span><button class="vbh" data-verb="skip" data-arg="wp" data-label="SKIP"' + (K.ok ? '' : ' disabled') + ' title="' + esc(K.ok ? 'Sends: ' + K.sends : K.why) + '">SKIP<i></i></button></div>' : '') +
      '<div class="muted small">Press and hold 1.5 s.</div>';
    pop.hidden = false;
    pop.style.left = Math.max(8, r.left - 40) + 'px';
    pop.style.top = (r.top - pop.offsetHeight - 10) + 'px';
  });
  document.addEventListener('mousedown', function (e) { var p = $('vb-pop'); if (p && !p.hidden && !e.target.closest('#vb-pop,#vb-more')) p.hidden = true; });
  // map-point verbs: arm the pick; ORBIT / LOOK AT also list the targets in sensor range
  $('modebar').addEventListener('click', function (e) {
    var b = e.target.closest('[data-pick]');
    if (!b || b.disabled) return;
    var verb = b.dataset.pick;
    var on = !(GO.on && GO.verb === verb);
    // list the targets first: arming redraws the bar, and a detached button has no position
    if (on && (verb === 'orbit' || verb === 'lookAt') && Ops.showTargets) Ops.showTargets(b, verb === 'orbit' ? 'orbit' : 'cam');
    gotoArm(on, verb);
  });

  function renderModeBar(s, v) {
    if (v && v.connected && v.verbs) { renderVerbBar(s, v); fitLegend(); return; }
    var bar = $('modebar');
    var list = v && v.connected && MODEBAR[v.vclass];
    var avail = {};
    ((s && s.modes) || []).forEach(function (n) { avail[String(n).toUpperCase()] = n; });
    var items = (list || []).filter(function (m) { return avail[m[1]]; });
    bar.hidden = !items.length;
    if (!items.length) { mbSig = ''; return; }
    var cur = String(v.mode || '').toUpperCase();
    var vsig = v.verbs ? Object.keys(v.verbs).map(function (k) { return k + (v.verbs[k].ok ? 1 : 0); }).join('') : '';
    var sig = v.key + '|' + items.map(function (m) { return m[1]; }).join(',') + '|' + cur + '|' + GO.on + '|' + v.armed + '|' + (v.paused ? Math.floor(v.paused.min) : '-') + '|' + (s.vehicles || []).length + '|' + vsig;
    fitLegend();
    if (sig === mbSig) return;
    if (mbHold) return;                  // do not rebuild under a finger
    mbSig = sig;
    bar.innerHTML = '<div class="who">MODE<b>' + esc(v.name) + '</b></div>' + items.map(function (m) {
      var on = cur === m[1] && !GO.on;   // one highlighted button: GO TO armed takes it over until the point is sent or Esc
      var vb = verbFor(m[0], v);
      if (vb) {                          // commands.json says what this sends (phase 2)
        var d = v.verbs[vb];
        // MISSION is current only while the mission runs: paused or complete in AUTO, CONTINUE / RESTART stay pressable
        if (m[0] === 'MISSION') on = !!(v.task && /^EXECUTING/.test(v.task.text)) && !GO.on;
        return '<button data-verb="' + vb + '" data-label="' + m[0] + '" class="' + (on ? 'cur' : '') + (m[2] ? ' caution' : '') + '"' + (d.ok || on ? '' : ' disabled') +
          ' title="' + esc(on ? 'Current: ' + (v.task ? v.task.text : cur) : d.ok ? 'Press and hold 1.5 s: ' + d.label + ' → ' + v.name + '. Sends: ' + d.sends : d.label + ' ' + d.why) + '">' +
          m[0] + '<small>' + esc(m[0] === 'MISSION' ? vb : m[1]) + '</small><i></i></button>' + (m[0] === 'MISSION' ? pauseBtn(v) : '');
      }
      var tip = on ? 'Current mode' : 'Press and hold 1.5 s: ' + m[0] + ' (' + m[1] + ') on ' + esc(v.name);
      return '<button data-mode="' + esc(avail[m[1]]) + '" data-label="' + m[0] + '" class="' + (on ? 'cur' : '') + (m[2] ? ' caution' : '') + '"' +
        ' title="' + tip + '">' +
        m[0] + '<small>' + m[1] + '</small><i></i></button>' + (m[0] === 'MISSION' ? pauseBtn(v) : '');
    }).join('') + (v.vclass !== 'Rover' && avail.GUIDED ? '<button class="goto" id="mb-target" title="Orbit or point the camera at a zone object within sensor range">TARGET<small>orbit · camera</small></button>' : '');
    fitLegend();
  }
  // the legend wraps instead of running under the mode bar
  function fitLegend() {
    var bar = $('modebar'), lg = $('legend'), mw = $('map').clientWidth;
    if (lg.closest('.layers')) return;   // the legend sits in MAP LAYERS now
    lg.style.maxWidth = bar.hidden || $('app').classList.contains('plan') ? '' : Math.max(160, mw - 62 - bar.offsetWidth - 36) + 'px';
  }
  addEventListener('resize', fitLegend);

  // ---------------------------------------------------------------- GO TO (GUIDED): click the button, then the map
  var GO = { on: false };
  function gotoArm(on, verb) {
    GO.on = on;
    GO.verb = on ? (verb || 'goto') : null;
    $('map').classList.toggle('gotopick', on);
    var b = $('mb-goto');
    if (b) b.classList.toggle('on', on);
    mbSig = '';                          // redraw the bar: GO TO armed is the one highlighted button
    if (S.st) renderModeBar(S.st, active(S.st));
    if (on) {
      if (XY.on) setXY(false);
      var v = active(S.st);
      var what = { 'goto': 'goes there in GUIDED', orbit: 'orbits it at the present height', lookAt: 'points the camera at it', landAt: 'flies there and lands over it' }[GO.verb];
      // ORBIT / LOOK AT: the targets list says it already, and a toast would sit under it
      if (GO.verb === 'goto' || GO.verb === 'landAt') toast('Press and hold a point on the map 1.5 s: ' + (v ? v.name : 'the vehicle') + ' ' + what + '. Stays on for more points · press the button again or Esc ends', 5000);
      gmRequest();
    } else {
      gpCancel(); gmClear(); $('gm-note').hidden = true;
    }
  }
  $('modebar').addEventListener('click', function (e) {
    if (e.target.closest('#mb-goto')) gotoArm(!GO.on, 'goto');
  });
  addEventListener('keydown', function (e) { if (e.key === 'Escape' && GO.on) gotoArm(false); });
  // GO TO: press and hold 1.5 s on the map (a click or a drag does nothing). A ring fills while holding.
  var gp = null;
  function gpCancel() {
    if (!gp) return;
    clearInterval(gp.t);
    map.removeLayer(gp.mk);
    gp = null;
  }
  map.on('mousedown', function (e) {
    if (!GO.on || S.screen !== 'FLY' || (e.originalEvent && e.originalEvent.button > 0)) return;
    var v = active(S.st);
    if (!v || !v.connected) return;
    gpCancel();
    var t0 = performance.now();
    var mk = L.marker(e.latlng, { interactive: false, zIndexOffset: 2000, icon: L.divIcon({ className: '', iconSize: [44, 44], iconAnchor: [22, 22],
      html: '<svg class="gpring" width="44" height="44" viewBox="0 0 44 44"><circle cx="22" cy="22" r="18" class="bg"/><circle cx="22" cy="22" r="18" class="fg" stroke-dasharray="0 200"/><circle cx="22" cy="22" r="3" class="dot"/></svg>' }) }).addTo(map);
    gp = { mk: mk, ll: e.latlng, pt: e.containerPoint, key: v.key, t: setInterval(function () {
      var p = Math.min(1, (performance.now() - t0) / 1500);
      var c = mk.getElement() && mk.getElement().querySelector('.fg');
      if (c) c.setAttribute('stroke-dasharray', (p * 113.1).toFixed(1) + ' 200');
      if (p >= 1) { var g = gp; clearInterval(g.t); gp = null; GO.sentAt = Date.now(); gotoSend(g); }
    }, 30) };
  });
  map.on('mousemove', function (e) { if (gp && e.containerPoint.distanceTo(gp.pt) > 8) gpCancel(); });
  map.on('mouseup dragstart zoomstart', gpCancel);
  $('map').addEventListener('contextmenu', function (e) { if (GO.on) e.preventDefault(); }, true);
  map.on('click', function () {
    if (GO.on && S.screen === 'FLY' && !gp && Date.now() - (GO.sentAt || 0) > 800) toast((PICK[GO.verb] || 'GO TO') + ': press and hold the point for 1.5 s', 2000);
  });

  function gotoSend(g) {
    var v = active(S.st);
    var mk = g.mk;
    if (!v || v.key !== g.key) { map.removeLayer(mk); toast('Selected vehicle changed: GO TO not sent', 4000); return; }
    var code = GO.verb === 'lookAt' ? null : GM.codeAt(g.ll);
    if (GO.verb === 'orbit' || GO.verb === 'lookAt') {
      var isOrb = GO.verb === 'orbit';
      if (isOrb && (code === '2' || code === '1')) { map.removeLayer(mk); toast('ORBIT AT not sent: the ground there or on the way is above ' + v.name + "'s altitude less the clearance. Climb first", 7000); return; }
      if (isOrb && setKeys().length > 1) { map.removeLayer(mk); gotoArm(false); orbitMulti(g.ll, null, 0); return; }
      var r = isOrb ? (Ops.orbitRadius ? Ops.orbitRadius(v) : 100) : 0;
      var oalt = Math.max(v.vclass === 'Plane' ? 30 : 5, Math.round(v.alt));
      if (isOrb) orbitSent(v.key, g.ll.lat, g.ll.lng, r);
      send({ type: 'verb', verb: GO.verb, keys: !isOrb && setKeys().length > 1 ? S.set.slice() : [v.key], args: isOrb ? { lat: g.ll.lat, lon: g.ll.lng, value: r, alt: oalt, cam: true } : { lat: g.ll.lat, lon: g.ll.lng } });
      mk.setIcon(L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="gpdone"></div>' }));
      setTimeout(function () { map.removeLayer(mk); }, 8000);
      toast((isOrb ? 'ORBIT AT sent: ' + v.name + ' circles this point, radius ' + U.a(r) + (missionAt(v) ? ' · mission paused at ' + missionAt(v) + ', CONTINUE picks it up there' : '') : 'LOOK AT sent: ' + v.name + "'s camera on this point") + (code === '9' ? ' · no terrain data there: not checked' : ''), 5000);
      return;
    }
    if (code === '2' || code === '1') {
      map.removeLayer(mk);
      toast('GO TO not sent: ' + (code === '2' ? 'the ground there' : 'the ground on the way') + ' is above ' + v.name + "'s altitude less the clearance. Climb first (ALT), or pick a point outside the red area", 7000);
      return;
    }
    if (GO.verb === 'landAt') { map.removeLayer(mk); gotoArm(false); landAtConfirm(v, g.ll, code); return; }
    var cls = v.vclass, alt = cls === 'Rover' ? 0 : Math.max(cls === 'Plane' ? 30 : 5, Math.round(v.alt));
    var d = map.distance([v.lat, v.lon], g.ll);
    var brg = (Math.atan2((g.ll.lng - v.lon) * Math.cos(v.lat * Math.PI / 180), g.ll.lat - v.lat) * 180 / Math.PI + 360) % 360;
    if (setKeys().length > 1) { map.removeLayer(mk); setPreview('goto', 'GO TO', { lat: g.ll.lat, lon: g.ll.lng }); return; }
    if (v.verbs && v.verbs.goto) send({ type: 'verb', verb: 'goto', keys: [v.key], args: { lat: g.ll.lat, lon: g.ll.lng, value: alt } });
    else send({ type: 'action', key: v.key, act: 'goto', lat: g.ll.lat, lon: g.ll.lng, value: alt });
    mk.setIcon(L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="gpdone"></div>' }));
    setTimeout(function () { map.removeLayer(mk); }, 8000);
    toast('GO TO sent: ' + v.name + ' → ' + fmtDist(d) + ' at ' + Math.round(brg) + '°, ' + (cls === 'Rover' ? 'ground' : U.a(alt) + ' rel') + (code === '9' ? ' · no terrain data there: not checked' : ''), 5000);
  }

  // GO TO overlay: where the selected vehicle cannot fly in a straight line at its present altitude (host: GotoMask)
  var GM = { lyr: null, seq: 0, d: null, alt: null, at: 0, key: null };
  GM.codeAt = function (ll) {
    var d = GM.d;
    if (!d || !d.grid || ll.lat < d.s || ll.lat > d.n || ll.lng < d.w || ll.lng > d.e) return null;
    var r = Math.min(d.ny - 1, Math.floor((d.n - ll.lat) / (d.n - d.s) * d.ny)), c = Math.min(d.nx - 1, Math.floor((ll.lng - d.w) / (d.e - d.w) * d.nx));
    return d.grid.charAt(r * d.nx + c);
  };
  function gmClear() { if (GM.lyr) { map.removeLayer(GM.lyr); GM.lyr = null; } GM.d = null; }
  function gmRequest() {
    var v = active(S.st);
    if (!GO.on || GO.verb === 'lookAt' || !v || !v.hasPos || v.vclass === 'Rover') { gmClear(); $('gm-note').hidden = true; return; }
    var b = map.getBounds(), sz = map.getSize(), nx = 72, ny = Math.max(8, Math.min(96, Math.round(nx * sz.y / Math.max(1, sz.x))));
    GM.alt = v.alt; GM.at = Date.now(); GM.key = v.key;
    send({ type: 'gotoMask', key: v.key, seq: ++GM.seq, s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast(), nx: nx, ny: ny });
  }
  (listeners.gotoMask = listeners.gotoMask || []).push(function (m) {   // Ops is defined further down
    if (m.seq !== GM.seq || !GO.on) return;
    if (m.why || !m.grid) { gmClear(); toast('GO TO terrain check unavailable: ' + (m.why || 'no data'), 4000); return; }
    var cv = document.createElement('canvas'); cv.width = m.nx; cv.height = m.ny;
    var cx = cv.getContext('2d'), img = cx.createImageData(m.nx, m.ny);
    for (var i = 0; i < m.grid.length; i++) {
      var ch = m.grid.charAt(i), o = i * 4;
      var col = ch === '2' ? [229, 72, 77, 140] : ch === '1' ? [229, 72, 77, 60] : ch === '9' ? [120, 130, 140, 45] : [0, 0, 0, 0];
      img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = col[3];
    }
    cx.putImageData(img, 0, 0);
    var bounds = [[m.s, m.w], [m.n, m.e]];
    if (GM.lyr) GM.lyr.setUrl(cv.toDataURL()).setBounds(L.latLngBounds(bounds));
    else GM.lyr = L.imageOverlay(cv.toDataURL(), bounds, { opacity: 1, interactive: false, className: 'gmask', zIndex: 350 }).addTo(map);
    GM.d = m;
    var n2 = (m.grid.match(/2/g) || []).length, n1 = (m.grid.match(/1/g) || []).length;
    $('gm-note').hidden = false;
    $('gm-note').innerHTML = '<b>' + (PICK[GO.verb] || 'GO TO') + '</b> red: ground above ' + U.a(m.alt) + ' AMSL less ' + U.a(m.clr) + ' clearance · light red: clear there, but the straight line crosses it' + (n1 + n2 ? '' : ' · <span class="ok">all of this view is reachable</span>');
  });
  map.on('moveend', function () { if (GO.on) gmRequest(); });
  setInterval(function () {
    if (!GO.on) return;
    var v = active(S.st);
    if (!v) return;
    if (v.key !== GM.key || Math.abs((v.alt || 0) - (GM.alt || 0)) > 15 || Date.now() - GM.at > 15000) gmRequest();
  }, 1000);

  function mbStop(cancelled) {
    if (!mbHold) return;
    clearInterval(mbHold.t);
    mbHold.b.classList.remove('holding');
    mbHold.b.querySelector('i').style.width = '0';
    if (cancelled) toast('Hold ' + mbHold.b.dataset.label + ' for 1.5 s to send it', 2500);
    mbHold = null;
    mbSig = '';
  }
  // several vehicles: what each will get, then one more hold to send it to all
  // ---------------------------------------------------------------- ORBIT on a selection (15 Dec)
  // One centre; each vehicle on its own ring, the operator's radius first, then one GO TO spacing (PREFERENCES ·
  // MULTI-VEHICLE) further out per vehicle, at its present height. A mission in progress is left at its waypoint:
  // CONTINUE rejoins it there (AUTO resumes the current item).
  function missionAt(x) { return x && x.task && /^EXECUTING/.test(x.task.text) && x.wpCount > 1 ? 'WP ' + x.wp + '/' + (x.wpCount - 1) : ''; }
  var lyrOrbPrev = L.layerGroup().addTo(map);
  function orbitMulti(ll, name, reachM) {
    var vs = targets(), M = Ops.multi || { spacing: 100 };
    var go = vs.filter(function (x) { return x.verbs ? x.verbs.orbit && x.verbs.orbit.ok : x.inAir && x.vclass !== 'Rover'; });
    var skip = vs.filter(function (x) { return go.indexOf(x) < 0; });
    var own = function (x) { return Ops.orbitRadius ? Ops.orbitRadius(x) : 100; };
    go.sort(function (a, b) { return own(a) - own(b); });
    var rings = [];
    go.forEach(function (x, i) { rings.push(i ? Math.max(own(x), rings[i - 1] + M.spacing) : own(x)); });
    lyrOrbPrev.clearLayers();
    L.circleMarker(ll, { radius: 6, color: '#8FD3FF', weight: 2, fillOpacity: .3, interactive: false }).addTo(lyrOrbPrev);
    rings.forEach(function (r, i) {
      L.circle(ll, { radius: r, color: '#E0A832', weight: 1.5, dashArray: '6 6', fill: false, interactive: false }).addTo(lyrOrbPrev)
        .bindTooltip(go[i].name, { permanent: true, direction: 'top', className: 'orbtip', offset: [0, 0] });
    });
    var facts = go.map(function (x, i) {
      var alt = Math.max(x.vclass === 'Plane' ? 30 : 5, Math.round(x.alt));
      var reachW = reachM > 0 && rings[i] < reachM;
      return [x.name, 'radius ' + U.a(rings[i]) + ' · at ' + U.a(alt) + ' · ' + fmtDist(map.distance([x.lat, x.lon], ll)) + ' away' +
        (missionAt(x) ? ' · leaves the mission at ' + missionAt(x) + ', CONTINUE picks it up there' : '') + (reachW ? ' · INSIDE the threat\'s reach' : ''), reachW ? 'warning' : null];
    }).concat(skip.map(function (x) {
      var d = x.verbs && x.verbs.orbit;
      return [x.name, 'skipped: ' + (d && d.why ? d.why : 'not airborne'), 'caution'];
    }));
    if (go.length > 1) facts.push(['Spacing', 'rings ' + U.a(M.spacing) + ' apart round one centre, each at its present height (PREFERENCES · GO TO spacing)']);
    confirmHold({
      kicker: 'SELECTED · ' + vs.length, title: 'Orbit ' + (name || 'this point') + ' → ' + go.length + ' of ' + vs.length,
      veh: go.map(function (x) { return x.name; }).join(', ') || 'none',
      facts: facts, hold: go.length ? 'Hold to send ORBIT AT to ' + go.length : 'Nothing to send',
      vdet: '<span class="muted">Each vehicle is checked again when it is sent, also against terrain. The rings are drawn on the map.</span>',
      onConfirm: function () {
        go.forEach(function (x, i) {
          var alt = Math.max(x.vclass === 'Plane' ? 30 : 5, Math.round(x.alt));
          setTimeout(function () {
            orbitSent(x.key, ll.lat, ll.lng, rings[i]);
            if (x.verbs && x.verbs.orbit) send({ type: 'verb', verb: 'orbit', keys: [x.key], args: { lat: ll.lat, lon: ll.lng, value: rings[i], alt: alt, cam: true } });
            else send({ type: 'action', key: x.key, act: 'orbit', lat: ll.lat, lon: ll.lng, value: rings[i], alt: alt, cam: true });
          }, i * 150);
        });
        if (go.length) toast('ORBIT AT sent to ' + go.map(function (x, i) { return x.name + ' (r ' + U.a(rings[i]) + ')'; }).join(', '), 6000);
        setTimeout(function () { lyrOrbPrev.clearLayers(); }, 8000);
      },
      onCancel: function () { lyrOrbPrev.clearLayers(); }
    });
  }

  function setPreview(verb, label, args, keys) {
    keys = keys || S.set;
    var vs = ((S.st && S.st.vehicles) || []).filter(function (x) { return keys.indexOf(x.key) >= 0; });
    var M = Ops.multi || { spacing: 100, step: 15, startSec: 60 };
    var go = vs.filter(function (x) { return x.verbs && x.verbs[verb] && x.verbs[verb].ok; });
    var facts = vs.map(function (x) {
      var d = x.verbs && x.verbs[verb];
      return [x.name, d ? (d.ok ? d.sends : 'not sent: ' + d.why) : 'not sent', d && d.ok ? null : 'caution'];
    });
    if (verb === 'start' && go.length > 1) facts.push(['Timing', go.map(function (x, i) { return x.name + ' +' + (i * M.startSec) + ' s'; }).join(' · ')]);
    if (verb === 'return' && go.length > 1) facts.push(['Altitudes', 'GUIDED to home at RTL altitude + ' + M.step + ' m per vehicle (fleet order), then RTL on arrival; rovers RTL directly']);
    if (verb === 'loiter') facts.push(['Where', 'planes circle the point where they are when it arrives, at their present height; copters stop and hold; CONTINUE rejoins the mission']);
    if (verb === 'goto' && go.length > 1) facts.push(['Spread', 'ring of ' + go.length + ' slots, ' + M.spacing + ' m apart, round the point']);
    confirmHold({
      kicker: 'SELECTED · ' + vs.length, title: label + ' → ' + go.length + ' of ' + vs.length, veh: go.map(function (x) { return x.name; }).join(', ') || 'none',
      facts: facts, hold: 'Hold to send ' + label + ' to ' + go.length,
      vdet: '<span class="muted">Each vehicle is checked again when it is sent; GO TO and ORBIT also against terrain.</span>',
      onConfirm: function () { if (go.length) send({ type: 'verb', verb: verb, keys: go.map(function (x) { return x.key; }), args: args || {} }); }
    });
  }

  // ---------------------------------------------------------------- how each vehicle comes down (LAND, RETURN)
  var lyrLand = L.layerGroup().addTo(map), landClr = 0;
  function isVtol(x) { return x.vclass === 'Plane' && !!(x.landing && (x.landing.vtol || x.landing.Q_ENABLE > 0)); }
  function lp(x, n) { return x.landing && x.landing[n] != null ? +x.landing[n] : null; }
  /** One vehicle: how it lands from here, whether it can, and what to draw. */
  function landPlan(x) {
    var o = { v: x, ok: true, draw: [] };
    var here = [x.lat, x.lon];
    if (x.vclass === 'Copter') {
      var sp = (lp(x, 'LAND_SPEED') || 50) / 100;
      o.how = 'Straight down where it is · ' + U.a(x.alt) + ' to go, about ' + fmtDur(Math.max(0, x.alt - 10) / 1.5 + Math.min(10, x.alt) / sp);
      o.draw.push(['down', here, 'LAND ↓']);
    } else if (isVtol(x)) {
      var r = Math.abs(lp(x, 'WP_LOITER_RAD') || (x.settings && x.settings.orbitRadius) || 80), qa = lp(x, 'Q_RTL_ALT') || 15;
      o.how = 'Circles down here (radius ' + U.a(r) + ') to ' + U.a(qa) + ' (Q_RTL_ALT), changes to hover, lands vertically at the centre';
      o.draw.push(['circle', here, r, 'VTOL ↓ at ' + U.a(qa)]);
    } else if (x.vclass === 'Plane') {
      var ld = x.landing || {};
      if (ld.landStart != null) {
        o.how = 'Flies the landing approach in its mission: joins at item ' + ld.landStart + (ld.touchdown ? ', touchdown at item ' + ld.touchdown.seq + ' (' + fmtDist(map.distance(here, [ld.touchdown.lat, ld.touchdown.lon])) + ' away)' : '');
        if (ld.approach && ld.approach.length) o.draw.push(['approach', here, ld.approach, ld.touchdown]);
      } else if (x.home && Ops.landing) {
        // no approach in its mission: the host adds the landing block at home (Core/LandingBlocks), terrain-checked, and flies it
        var r0 = Math.PI / 180, inB = (Math.atan2((x.home.lon - here[1]) * Math.cos((x.home.lat + here[0]) / 2 * r0), x.home.lat - here[0]) / r0 + 360) % 360;
        var hdg = Ops.landing.heading(x.windFrom, x.windMs, inB);
        var blk = Ops.landing.build('fw', { lat: x.home.lat, lon: x.home.lon, hdg: hdg }, Ops.landing.profileOf(x, 'fw'));
        o.how = 'No landing approach in its mission: adds the landing block at home and flies it (lands on ' + ('00' + Math.round(hdg)).slice(-3) + '°' + (x.windMs > 2 ? ' into the wind' : '') +
          ', circles down ' + fmtDist(blk.patternM) + ' out to ' + U.a(blk.patternAltM) + ', ' + fmtDist(blk.finalM) + ' final). It is checked against terrain first (other headings tried) and written to the vehicle\'s mission after its last item. ' +
          'If that fails: AUTOLAND if its firmware has it, else RETURN, where it circles home and must be landed by hand';
        o.warn = true;
        var pts = blk.items.filter(function (it) { return it.cmd !== 189; }).map(function (it) { return [it.lat, it.lon]; });
        o.draw.push(['approach', here, pts, { lat: x.home.lat, lon: x.home.lon, seq: 'new' }]);
      } else {
        o.how = 'No landing approach in its mission and no home: AUTOLAND if its firmware has it, else RETURN, where it circles home and must be landed by hand';
        o.warn = true;
      }
    } else { o.ok = false; o.how = 'Not an aircraft'; }
    return o;
  }
  function drawLand(plans) {
    clearTimeout(landClr); lyrLand.clearLayers();
    var col = '#FF8A8A';
    plans.forEach(function (o) {
      o.draw.forEach(function (d) {
        if (d[0] === 'down') L.circleMarker(d[1], { radius: 9, color: col, weight: 2.5, fill: false, interactive: false }).bindTooltip(esc(o.v.name) + ' · ' + d[2], { permanent: true, direction: 'right', offset: [10, 0], className: 'landtip' }).addTo(lyrLand);
        if (d[0] === 'circle') {
          L.circle(d[1], { radius: d[2], color: col, weight: 2, dashArray: '8 6', fill: true, fillColor: col, fillOpacity: .06, interactive: false }).addTo(lyrLand);
          L.circleMarker(d[1], { radius: 5, color: col, weight: 2, fillColor: '#05080C', fillOpacity: 1, interactive: false }).bindTooltip(esc(o.v.name) + ' · ' + d[3], { permanent: true, direction: 'right', offset: [8, 0], className: 'landtip' }).addTo(lyrLand);
        }
        if (d[0] === 'approach') {
          L.polyline([d[1], d[2][0]], { color: col, weight: 1.8, dashArray: '4 6', interactive: false }).addTo(lyrLand);
          L.polyline(d[2], { color: col, weight: 3.5, opacity: .9, interactive: false }).addTo(lyrLand);
          if (d[3]) L.circleMarker([d[3].lat, d[3].lon], { radius: 7, color: col, weight: 2.5, fillColor: col, fillOpacity: .5, interactive: false }).bindTooltip(esc(o.v.name) + ' · touchdown', { permanent: true, direction: 'right', offset: [8, 0], className: 'landtip' }).addTo(lyrLand);
        }
        if (d[0] === 'home') L.polyline([d[1], d[2]], { color: col, weight: 1.8, dashArray: '4 6', interactive: false }).addTo(lyrLand);
      });
    });
  }
  /** LAND AT: copters and QuadPlanes, one at a time, airborne. */
  function landAtBtn(v, many) {
    if (many || !(v.vclass === 'Copter' || isVtol(v))) return '';
    var on = GO.on && GO.verb === 'landAt', ok = v.armed && v.inAir;
    return '<button class="goto caution' + (on ? ' on' : '') + '" data-pick="landAt"' + (ok ? '' : ' disabled') + ' title="' + esc(ok ? 'Click, then press and hold a map point 1.5 s: ' + v.name + ' flies there at its present height, then ' + (isVtol(v) ? 'circles down over it to Q_RTL_ALT and lands vertically' : 'lands straight down') : 'LAND AT: airborne vehicles only') + '">LAND AT<small>map point</small></button>';
  }
  function landAtConfirm(v, ll, code) {
    if (code === '2' || code === '1') { toast('LAND AT not sent: the ground ' + (code === '2' ? 'there' : 'on the way') + ' is above ' + v.name + "'s altitude less the clearance. Climb first, or pick a point outside the red area", 7000); return; }
    var vt = isVtol(v), d = map.distance([v.lat, v.lon], ll), t = v.gs > 2 ? d / v.gs : null;
    var r = Math.abs(lp(v, 'WP_LOITER_RAD') || 80), qa = lp(v, 'Q_RTL_ALT') || 15;
    var plan = { v: v, ok: true, draw: vt ? [['circle', [ll.lat, ll.lng], r, 'VTOL ↓ at ' + U.a(qa)]] : [['down', [ll.lat, ll.lng], 'LAND ↓']] };
    plan.draw.push(['home', [v.lat, v.lon], [ll.lat, ll.lng]]);
    drawLand([plan]);
    var hits = Ops.zones && Ops.zones.pointHits ? Ops.zones.pointHits(ll.lat, ll.lng) : [];
    var facts = [['Point', ll.lat.toFixed(6) + ', ' + ll.lng.toFixed(6) + ' · ' + fmtDist(d) + (t ? ' · about ' + fmtDur(t) : '')],
      ['Then', vt ? 'GUIDED there at ' + U.a(v.alt) + ', circles down over it (radius ' + U.a(r) + ') to ' + U.a(qa) + ' (Q_RTL_ALT), hovers, lands vertically at the point'
        : 'GUIDED there at ' + U.a(v.alt) + ', stops over it and lands straight down'],
      ['Abandoned', 'if it leaves GUIDED on the way (RC, failsafe, another command); a lost link leaves it ' + (vt ? 'circling' : 'holding') + ' the point']];
    hits.forEach(function (h) { facts.push(['WARNING', 'The point is inside ' + h.what + ' "' + h.name + '"', 'warning']); });
    if (code === '9') facts.push(['Terrain', 'no terrain data there: not checked', 'caution']);
    confirmHold({
      mapView: true, kicker: 'CONFIRM LANDING · ' + (vt ? 'QUADPLANE' : 'COPTER'), title: 'Land ' + v.name + ' at this point', veh: v.name, facts: facts,
      hold: 'Hold to send LAND AT', vdet: '<span class="muted">Drawn on the map: the way there and where it comes down.</span>',
      onConfirm: function () { send({ type: 'action', key: v.key, act: 'landAt', lat: ll.lat, lon: ll.lng }); toast('LAND AT sent to ' + v.name, 4000); landClr = setTimeout(function () { lyrLand.clearLayers(); }, 30000); },
      onCancel: function () { lyrLand.clearLayers(); }
    });
  }
  // LAND (17 Dec: one button for the selection, LAND HERE and LAND ALL before): always the best landing each one has, and
  // where a plane has none, AUTOLAND or RETURN with a warning rather than a refusal
  function landPreview(keys) {
    var vs = ((S.st && S.st.vehicles) || []).filter(function (x) { return keys.indexOf(x.key) >= 0 && x.connected && x.vclass !== 'Rover'; });
    var air = vs.filter(function (x) { return x.armed; });
    if (!air.length) { toast('No armed aircraft selected: nothing to land', 4000); return; }
    var plans = air.map(function (x) { return landPlan(x); });
    var go = plans.filter(function (o) { return o.ok; });
    // copters coming straight down close together
    var cops = go.filter(function (o) { return o.v.vclass === 'Copter'; }), near = [];
    for (var i = 0; i < cops.length; i++) for (var j = i + 1; j < cops.length; j++) {
      var dd = map.distance([cops[i].v.lat, cops[i].v.lon], [cops[j].v.lat, cops[j].v.lon]);
      if (dd < 15) near.push(cops[i].v.name + ' / ' + cops[j].v.name + ' ' + Math.round(dd) + ' m');
    }
    drawLand(plans);
    confirmHold({
      mapView: true,
      kicker: 'CONFIRM LANDING · ' + air.length + ' SELECTED',
      title: 'Land ' + (air.length === 1 ? air[0].name : air.length + ' vehicles') + (go.length < air.length ? ' (' + go.length + ' of ' + air.length + ')' : ''),
      veh: go.map(function (o) { return o.v.name; }).join(', ') || 'none',
      facts: plans.map(function (o) { return [o.v.name + (isVtol(o.v) ? ' · VTOL' : o.v.vclass === 'Plane' ? ' · FW' : ' · ' + o.v.vclass.toUpperCase()), o.how, !o.ok ? 'warning' : o.warn ? 'caution' : null]; })
        .concat(near.length ? [['SPACING', 'Copters landing within 15 m of each other: ' + near.join(', ') + '. Move one with GO TO first, or LAND AT a clear point', 'caution']] : []),
      hold: go.length ? 'Hold to LAND ' + go.length : 'Nothing can be sent',
      vdet: '<span class="muted">Drawn on the map: where each one comes down. Vehicles that are disarmed are left alone. Each is checked again when it is sent.</span>',
      onConfirm: function () {
        if (!go.length) { lyrLand.clearLayers(); return; }
        go.forEach(function (o, i) { setTimeout(function () { send({ type: 'action', key: o.v.key, act: 'land', emergency: true }); }, i * 150); });
        toast('LAND sent to ' + go.length, 4000);
        landClr = setTimeout(function () { lyrLand.clearLayers(); }, 20000);
      },
      onCancel: function () { lyrLand.clearLayers(); }
    });
  }
  /** Engineer: one press to make RETURN end on the ground (QuadPlane Q_RTL_MODE 1; plane RTL_AUTOLAND 1 when its mission has an approach). */
  function rtlFixes(vs) {
    if (!S.st || S.st.role !== 'ENGINEER') return '';
    var b = [];
    vs.forEach(function (x) {
      if (isVtol(x) && !(lp(x, 'Q_RTL_MODE') >= 1) && lp(x, 'Q_RTL_MODE') != null) b.push('<button class="vfix" data-key="' + esc(x.key) + '" data-p="Q_RTL_MODE" data-v="1">' + esc(x.name) + ': Q_RTL_MODE 1 (land vertically at home)</button>');
      else if (x.vclass === 'Plane' && !isVtol(x) && !(lp(x, 'RTL_AUTOLAND') >= 1) && lp(x, 'RTL_AUTOLAND') != null && x.landing && x.landing.landStart != null) b.push('<button class="vfix" data-key="' + esc(x.key) + '" data-p="RTL_AUTOLAND" data-v="1">' + esc(x.name) + ': RTL_AUTOLAND 1 (land on the mission approach)</button>');
    });
    return b.length ? '<div class="vfixes"><span class="muted">Engineer · make RETURN land:</span>' + b.join('') + '</div>' : '';
  }
  $('dlg-vdet').addEventListener('click', function (e) {
    var b = e.target.closest('button.vfix');
    if (!b || b.disabled) return;
    send({ type: 'paramSet', key: b.dataset.key, name: b.dataset.p, value: +b.dataset.v });
    b.disabled = true; b.textContent += ' · sent';
  });
  /** RETURN: whether each one lands at home or circles there, from its parameters. */
  function returnPreview(keys) {
    var vs = ((S.st && S.st.vehicles) || []).filter(function (x) { return keys.indexOf(x.key) >= 0 && x.connected; });
    var go = vs.filter(function (x) { return x.verbs && x.verbs['return'] && x.verbs['return'].ok; });
    if (!go.length) { toast('RETURN: ' + (vs[0] && vs[0].verbs && vs[0].verbs['return'] ? vs[0].verbs['return'].why : 'not offered'), 4000); return; }
    var M = Ops.multi || { step: 15 };
    var facts = vs.map(function (x) {
      var d = x.verbs && x.verbs['return'];
      if (!d || !d.ok) return [x.name, 'not sent: ' + (d ? d.why : 'not offered'), 'caution'];
      var ld = x.landing || {}, end, lvl = null;
      if (x.vclass === 'Copter') end = 'returns and lands at home';
      else if (x.vclass === 'Rover') end = 'drives home and stops';
      else if (isVtol(x)) { end = lp(x, 'Q_RTL_MODE') >= 1 ? 'returns, then lands vertically at home (Q_RTL_MODE ' + lp(x, 'Q_RTL_MODE') + ')' : 'returns and circles home: Q_RTL_MODE is 0, so it does not land; LAND then'; if (!(lp(x, 'Q_RTL_MODE') >= 1)) lvl = 'caution'; }
      else if (x.vclass === 'Plane') { var al = lp(x, 'RTL_AUTOLAND'); end = al >= 1 && ld.landStart != null ? 'returns and lands on its mission approach (RTL_AUTOLAND ' + al + ')' : 'returns and circles home: it does not land (' + (al >= 1 ? 'no landing approach in its mission' : 'RTL_AUTOLAND is 0') + '); land it with LAND / by hand'; if (!(al >= 1 && ld.landStart != null)) lvl = 'caution'; }
      return [x.name, end + ' · ' + fmtDist(x.distHome) + ' from home', lvl];
    });
    if (go.length > 1) facts.push(['Altitudes', 'GUIDED to home at RTL altitude + ' + M.step + ' m per vehicle (fleet order), then RTL on arrival']);
    confirmHold({
      mapView: true,
      kicker: 'CONFIRM RETURN · ' + vs.length, title: 'Return ' + (go.length === 1 ? go[0].name : go.length + ' vehicles') + ' home',
      veh: go.map(function (x) { return x.name; }).join(', '), facts: facts, hold: 'Hold to send RETURN',
      vdet: '<span class="muted">Whether RETURN ends on the ground is set on each vehicle: RTL_AUTOLAND (plane), Q_RTL_MODE (QuadPlane). Copters always land.</span>' + rtlFixes(vs),
      onConfirm: function () { send({ type: 'verb', verb: 'return', keys: go.map(function (x) { return x.key; }), args: {} }); }
    });
  }

  function mbPress(e) {
    var b = e.target.closest('button[data-mode],button[data-cmd],button[data-verb]');
    var v = active(S.st);
    if (!b || b.disabled || b.classList.contains('cur')) return;
    if (!v || !v.connected) return;
    e.preventDefault();
    try { b.setPointerCapture(e.pointerId); } catch (x) { }
    var key = v.key, mode = b.dataset.mode, label = b.dataset.label, name = v.name, t0 = performance.now();
    b.classList.add('holding');
    mbHold = { b: b, t: setInterval(function () {
      var p = Math.min(1, (performance.now() - t0) / 1500);
      b.querySelector('i').style.width = (p * 100) + '%';
      if (p < 1) return;
      mbStop(false);
      var cmd = b.dataset.cmd, verb = b.dataset.verb;
      var now = active(S.st);
      if (!now || now.key !== key) { toast('Selected vehicle changed: ' + label + ' not sent', 4000); return; }
      // LAND and RETURN show how each vehicle comes down before anything is sent
      if (verb === 'land') { landPreview(setKeys().length > 1 ? S.set.slice() : [key]); return; }
      if (verb === 'return') { returnPreview(setKeys().length > 1 ? S.set.slice() : [key]); return; }
      if (verb && setKeys().length > 1) { setPreview(verb, b.dataset.label); return; }
      if (verb) {
        var d = now.verbs && now.verbs[verb];
        var args = {};
        if (b.dataset.arg === 'wp') { args.wp = +($('vb-wp') || {}).value || 1; $('vb-pop').hidden = true; }
        if (b.dataset.verb === 'restart') $('vb-pop').hidden = true;
        send({ type: 'verb', verb: verb, keys: [key], args: args });
        toast((d ? d.label : label) + ' → ' + name + (d && d.sends ? ': ' + d.sends : ''), 4000);
        return;
      }
      if (cmd) { send({ type: cmd, key: key }); toast(label + ' sent to ' + name, 3000); return; }
      send({ type: 'setMode', key: key, mode: mode });
      // MISSION on the ground (armed, mission loaded): AUTO alone waits for throttle on a copter, so start it too
      if (label === 'MISSION' && now.armed && !now.inAir && now.wpCount > 1) setTimeout(function () { send({ type: 'action', key: key, act: 'missionStart' }); }, 700);
      toast(label + ' (' + mode + ') sent to ' + name + (label === 'MISSION' && now.armed && !now.inAir && now.wpCount > 1 ? ' with mission start, from WP 1' : ''), 3000);
      if (Ops.onModeSent) Ops.onModeSent(label, mode, key);
    }, 30) };
  }
  // the bar and its ⋯ popover (RESTART, SKIP) share the press-and-hold
  ['modebar', 'vb-pop'].forEach(function (id) {
    $(id).addEventListener('pointerdown', mbPress);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      $(id).addEventListener(ev, function () { if (mbHold) mbStop(true); });
    });
  });

  function showModeMenu(x, y) {
    var m = $('modemenu'), modes = (S.st && S.st.modes) || [];
    if (!modes.length) return;
    m.innerHTML = modes.map(function (n) { return '<button>' + esc(n) + '</button>'; }).join('');
    m.hidden = false;
    m.style.left = Math.min(x, innerWidth - 200) + 'px';
    m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + 'px';
    m.querySelectorAll('button').forEach(function (b) { b.onclick = function () { m.hidden = true; confirmCommand('Mode ' + b.textContent, b.textContent); }; });
  }
  document.addEventListener('mousedown', function (e) { if (!e.target.closest('#modemenu') && !e.target.closest('#cmds')) $('modemenu').hidden = true; });
  // B7 (18 Dec): Esc closes "Change mode…" too
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modemenu').hidden) { e.stopPropagation(); $('modemenu').hidden = true; } }, true);

  (listeners.verbResult = listeners.verbResult || []).push(function (m) { if (m.skipped || m.sent !== 1) toast(m.text, m.skipped ? 8000 : 4000); });
  (listeners.holdExpired = listeners.holdExpired || []).push(function (m) {
    var v = (S.st && S.st.vehicles || []).filter(function (x) { return x.key === m.key; })[0];
    if (Ops.say) Ops.say(m.name + ', hold limit. Return?', true);
    confirmHold({
      kicker: 'HOLD LIMIT', title: 'Return ' + m.name + '?', veh: m.name,
      facts: [['Why', m.why, 'warning'], ['Now', v ? (v.mode || '?').toUpperCase() + ' · ' + U.a(v.alt) + ' · ' + fmtDist(v.distHome) + ' from home' : '--'],
        ['Battery', v ? (v.battPct >= 0 ? v.battPct + '% ' : '') + '(' + v.battV.toFixed(1) + ' V)' : '--'],
        ['Cancel', 'keeps holding' + (m.batt ? '; the battery limit is not asked again for this hold' : '; the time limit starts again')]],
      hold: 'Hold to send RETURN',
      vdet: '<span class="muted">Set the limit in PREFERENCES · PAUSE / HOLD LIMIT.</span>',
      onConfirm: function () { send({ type: 'setMode', key: m.key, mode: 'RTL' }); },
      onCancel: function () { send({ type: 'holdExtend', key: m.key, batt: !!m.batt }); toast(m.name + ' keeps holding', 3000); }
    });
  });

  // terrain: projected ground contact / low clearance / possible impact, per vehicle (host checks every 2 s)
  // ---------------------------------------------------------------- toolbox hover labels: the title as a styled label
  // beside the button (native tooltips are slow and easy to miss over the map)
  document.querySelectorAll('.map-tools button').forEach(function (b) {
    var sync = function () { if (b.title) { b.dataset.tip = b.title; b.removeAttribute('title'); } };
    sync();
    new MutationObserver(sync).observe(b, { attributes: true, attributeFilter: ['title'] });
  });

  // ---------------------------------------------------------------- map alerts toggle (caution triangle in the toolbox)
  // Off hides the zone and terrain banners on the map; the triangle keeps the count and flashes while something is
  // hidden. A terrain WARNING (impact predicted) is never hidden. Alerts in the right panel are not affected.
  S.mapAlerts = store('opsgcs.mapAlerts') !== 'off';
  function mapAlertsApply() {
    var zh = $('zonehits'), th = $('terrhit');
    var nz = zh.children.length, nt = th.children.length, red = th.classList.contains('warning') && nt > 0;
    document.body.classList.toggle('malerts-off', !S.mapAlerts);
    var b = $('malerts'), n = (zh.hidden ? 0 : nz) + (th.hidden ? 0 : nt);
    b.classList.toggle('on', S.mapAlerts);
    b.classList.toggle('hidden-hits', !S.mapAlerts && n > 0);
    b.classList.toggle('red', red);
    b.setAttribute('aria-pressed', S.mapAlerts ? 'true' : 'false');
    $('malerts-n').textContent = n ? n : '';
    b.title = (S.mapAlerts ? 'Map alerts shown' : 'Map alerts hidden' + (n ? ' (' + n + ' active)' : '')) + '. Click to ' + (S.mapAlerts ? 'hide' : 'show') +
      ' the zone and terrain banners. A terrain impact warning always shows.';
  }
  $('malerts').onclick = function () {
    S.mapAlerts = !S.mapAlerts;
    store('opsgcs.mapAlerts', S.mapAlerts ? 'on' : 'off');
    mapAlertsApply();
    toast(S.mapAlerts ? 'Map alerts shown' : 'Map alerts hidden: the triangle flashes while any are active. A terrain impact warning still shows.', 3500);
  };
  // ---------------------------------------------------------------- dark hover labels instead of the white system tooltips
  // Any element with a title shows its text in a dark label (the map toolbox keeps its own, to the right).
  (function () {
    var tip = document.createElement('div'), cur = null, timer = 0;
    tip.className = 'uitip'; tip.hidden = true; document.body.appendChild(tip);
    function hideTip() { clearTimeout(timer); timer = 0; tip.hidden = true; cur = null; }
    function place(el) {
      var r = el.getBoundingClientRect();
      tip.hidden = false;
      var w = tip.offsetWidth, h = tip.offsetHeight;
      var x = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2));
      var y = r.top - h - 8;
      if (y < 6) y = r.bottom + 8;
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    }
    document.addEventListener('mousemove', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[title],[data-tip]') : null;
      if (t && t.closest('.map-tools')) t = null;
      if (t && !$('modal').hidden && !t.closest('#modal')) t = null;
      if (t && t.hasAttribute('title')) {
        var v = t.getAttribute('title');
        if (v) t.dataset.tip = v; else delete t.dataset.tip;
        t.removeAttribute('title');
      }
      if (!t || !t.dataset.tip) { hideTip(); return; }
      if (t === cur && !tip.hidden) { if (tip.textContent !== t.dataset.tip) { tip.textContent = t.dataset.tip; place(t); } return; }
      if (t === cur) return;
      hideTip();
      cur = t;
      timer = setTimeout(function () { if (cur !== t || !document.body.contains(t)) return; tip.textContent = t.dataset.tip; place(t); }, 350);
    }, true);
    document.addEventListener('mousedown', hideTip, true);
    document.addEventListener('mouseleave', hideTip);
    addEventListener('blur', hideTip);
  })();

  new MutationObserver(mapAlertsApply).observe($('zonehits'), { childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  new MutationObserver(mapAlertsApply).observe($('terrhit'), { childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  setTimeout(mapAlertsApply, 0);

  var terrSig = '';
  function renderTerrain(vs) {
    var rows = (vs || []).filter(function (v) { return v.terrWarn; });
    var sig = rows.map(function (v) { var x = v.terrWarn.escape; return v.key + v.terrWarn.lvl + v.terrWarn.text + (x ? Math.ceil(x.in) + x.cancelled + x.done : ''); }).join('|');
    if (sig === terrSig) return;
    terrSig = sig;
    var el = $('terrhit');
    el.hidden = !rows.length;
    var worst = rows.some(function (v) { return v.terrWarn.lvl !== 'caution'; });
    el.className = 'terrhit ' + (worst ? 'warning' : 'caution');
    el.innerHTML = rows.map(function (v) {
      var x = v.terrWarn.escape, tail = '';
      if (x && !x.cancelled && !x.done) tail = '<span class="tesc">ESCAPE (ORBIT / HOLD) IN <b class="mono">' + Math.ceil(x.in) + ' s</b><button class="tesc-x" data-esc="' + esc(v.key) + '">CANCEL</button></span>';
      else if (x && x.cancelled) tail = '<span class="tesc off">escape cancelled: you have control</span>';
      else if (x && x.done) tail = '<span class="tesc sent">ESCAPE SENT</span>';
      return '<div><b>' + esc(v.name) + '</b> ' + esc(v.terrWarn.text) + tail + '</div>';
    }).join('');
  }
  // CANCEL the automatic terrain escape: a plain click, because waiting is what sends it
  $('terrhit').addEventListener('pointerdown', function (e) {
    var b = e.target.closest('[data-esc]');
    if (!b) return;
    e.preventDefault();
    send({ type: 'terrEscapeCancel', key: b.dataset.esc });
    b.disabled = true; b.textContent = 'CANCELLING…';
  });

  // ALERTS is a tab under the map (14 Dec). The badge counts warnings and cautions not yet seen on that tab, and
  // flashes red while a new warning waits.
  S.alSeen = store('opsgcs.alerts.seen') || '';
  function alKey(a) { return a.t + '|' + a.veh + '|' + a.text; }
  function renderAlerts(alerts, force) {
    alerts = alerts || [];
    if (S.btab === 'alerts' && alerts.length && S.alSeen !== alKey(alerts[0])) { S.alSeen = alKey(alerts[0]); store('opsgcs.alerts.seen', S.alSeen); }
    var unseen = [];
    for (var ai = 0; ai < alerts.length && alKey(alerts[ai]) !== S.alSeen; ai++) if (alerts[ai].level >= 2) unseen.push(alerts[ai]);
    var badge = $('alerts-n');
    if (badge) {
      badge.textContent = unseen.length ? unseen.length : '';
      badge.className = 'abadge mono' + (unseen.some(function (a) { return a.level >= 3; }) ? ' red' : unseen.length ? ' amber' : '');
    }
    if ($('alerts-title')) $('alerts-title').textContent = 'ALERTS · ' + alerts.filter(function (a) { return a.level >= 2; }).length;
    // one line each, time first; filtered to the selected vehicles (and GCS-wide lines) unless ALL is on (15 Dec)
    var vs = (S.st && S.st.vehicles) || [], names = {}, sel = {};
    vs.forEach(function (v) { names[v.name] = 1; });
    var tg = targets();
    tg.forEach(function (v) { sel[v.name] = 1; });
    var shown = alerts.filter(function (a) { return !names[a.veh] || sel[a.veh]; });
    var scope = tg.length ? (tg.length > 1 ? 'Selected · ' : '') + tg.map(function (v) { return v.name; }).join(' · ') + ' + GCS' : 'GCS';
    // the others are hidden, not lost: how many, and whether one is a warning (the tab badge counts every vehicle)
    var rest = alerts.filter(function (a) { return names[a.veh] && !sel[a.veh]; });
    var restW = rest.filter(function (a) { return a.level >= 3; }).length;
    var sig = scope + '|' + shown.length + '|' + (shown[0] ? alKey(shown[0]) : '') + '|' + rest.length + '|' + restW;
    if (sig === S.alSig && !force) return;
    S.alSig = sig;
    if ($('al-scope')) $('al-scope').innerHTML = esc(scope + ' · ' + shown.length) + (rest.length ? ' <span class="' + (restW ? 'lv-warning' : 'muted') + '">· ' + rest.length + ' on other vehicles' + (restW ? ' (' + restW + ' warning' + (restW > 1 ? 's' : '') + ')' : '') + ': select them to see</span>' : '');
    if (!shown.length) { $('alerts').innerHTML = '<div class="muted">No alerts for the selection.</div>'; return; }
    $('alerts').innerHTML = shown.map(function (a) {
      var cls = a.level === 3 ? 'warning' : a.level === 2 ? 'caution' : a.level === 1 ? 'ok' : '';
      return '<div class="al1 ' + cls + '" title="' + esc(a.t + ' ' + a.veh + ': ' + a.text) + '"><span class="t">' + esc(a.t) + '</span><b>' + esc(a.veh) + '</b><span class="tx">' + esc(a.text) + '</span></div>';
    }).join('');
  }

  // ---------------------------------------------------------------- CAM (map tools, 15 Dec): the camera field of view, on or off.
  // The only place it is switched; while on it is the only field of view drawn (the viewshed turns off).
  $('camfov').addEventListener('click', function () {
    var on = !(S.st && S.st.layers && S.st.layers.camera);
    send({ type: 'layers', camera: on, camKeys: setKeys().length > 1 ? setKeys().slice() : [] });
    $('camfov').classList.toggle('on', on); $('camfov').setAttribute('aria-pressed', on ? 'true' : 'false');
    toast(on ? 'Camera view on: the camera field of view of every selected vehicle; the viewshed is off while it is on' : 'Camera view off', 3500);
  });

  // ---------------------------------------------------------------- FLY bottom tabs (14 Dec): TERRAIN · ALERTS · LIVE DATA
  S.btab = store('opsgcs.btab') || 'terrain';
  function setBtab(t) {
    S.btab = t; store('opsgcs.btab', t);
    document.querySelectorAll('#flyfoot [data-bt]').forEach(function (b) { var on = b.dataset.bt === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    document.querySelectorAll('#flyfoot [data-bp]').forEach(function (p) { p.hidden = p.dataset.bp !== t; });
    liveSync();
    if (S.st) { renderAlerts(S.st.alerts); renderLive(S.st); if (t === 'terrain') renderTimeline(active(S.st), S.st.mission); }
  }
  // the host sends every live value only while LIVE DATA is open on FLY and unfolded
  var liveWas = null;
  function liveSync() {
    var on = S.btab === 'live' && S.screen === 'FLY' && !$('app').classList.contains('foot-folded');
    if (on !== liveWas) { liveWas = on; send({ type: 'liveData', on: on }); }
  }
  document.querySelectorAll('#flyfoot [data-bt]').forEach(function (b) { b.addEventListener('click', function () { setBtab(b.dataset.bt); }); });
  screenHooks.push(function () { setTimeout(liveSync, 0); });
  setInterval(liveSync, 1000);   // folding the bar also stops the stream
  setTimeout(function () { setBtab(S.btab); }, 0);
  // LIVE DATA (15 Dec): the host sends a frame at 2 Hz, so the page keeps the last one between ticks (no blanking),
  // builds the rows once per vehicle and filter, and then only changes the value text (no flicker, scroll kept).
  // Values are for the focused vehicle: one vehicle at a time for now.
  var liveRows = {}, liveFor = '', liveLast = null;
  function renderLive(s) {
    var el = $('live');
    if (s.live) liveLast = { at: Date.now(), d: s.live };
    if (!el || S.btab !== 'live') return;
    var a = active(s);
    var L0 = liveLast && Date.now() - liveLast.at < 3000 && (!a || liveLast.d.key === a.key) ? liveLast.d : null;
    var q = ($('live-q').value || '').trim().toLowerCase();
    $('live-who').textContent = L0 ? L0.name + ' · ' + L0.items.length + ' values · 2 Hz · focused vehicle only' : a ? 'waiting for ' + a.name + '…' : 'select a vehicle';
    if (!L0) { if (liveFor !== 'none') { el.innerHTML = '<div class="muted">' + (a ? 'Waiting for ' + esc(a.name) + '…' : 'Select a connected vehicle.') + '</div>'; liveFor = 'none'; liveRows = {}; } return; }
    var items = q ? L0.items.filter(function (x) { return x[0].toLowerCase().indexOf(q) >= 0; }) : L0.items;
    var shape = L0.key + '|' + q + '|' + items.map(function (x) { return x[0]; }).join(',');
    if (shape !== liveFor) {
      liveFor = shape; liveRows = {};
      el.innerHTML = items.length ? items.map(function (x) { return '<span class="lk">' + esc(x[0]) + '</span><span class="lv" data-k="' + esc(x[0]) + '"></span>'; }).join('')
        : '<div class="muted">No value matches “' + esc(q) + '”.</div>';
      el.querySelectorAll('.lv').forEach(function (n) { liveRows[n.dataset.k] = n; });
    }
    items.forEach(function (x) { var n = liveRows[x[0]]; if (n && n.textContent !== x[1]) n.textContent = x[1]; });
  }
  $('live-q').addEventListener('input', function () { if (S.st) renderLive(S.st); });

  // ---------------------------------------------------------------- confirm dialog (hold to send)
  var hold = { timer: null, start: 0, label: '', onConfirm: null };
  function confirmHold(o) {
    hold.label = o.hold || 'Hold to send';
    hold.onConfirm = o.onConfirm;
    hold.onCancel = o.onCancel || null;
    $('dlg-kicker').textContent = o.kicker || 'CONFIRM COMMAND';
    $('dlg-title').textContent = o.title;
    $('dlg-veh').textContent = o.veh || '';
    $('dlg-vdet').innerHTML = o.vdet || '';
    $('dlg-facts').innerHTML = (o.facts || []).map(function (f) {
      return '<span class="k">' + esc(f[0]) + '</span><span' + (f[2] ? ' class="lv-' + f[2] + '"' : '') + '>' + esc(f[1]) + '</span>';
    }).join('');
    $('dlg-holdtxt').textContent = hold.label;
    $('dlg-fill').style.width = '0';
    $('modal').classList.toggle('mapview', !!o.mapView);
    var tipEl = document.querySelector('.uitip'); if (tipEl) tipEl.hidden = true;
    $('modal').hidden = false;
    $('dlg-cancel').focus();
  }
  function confirmCommand(label, mode) {
    var v = active(S.st);
    if (!v || !v.connected) return;
    // a command set (fleet group or ctrl-click): the mode goes to every connected vehicle in it
    var keys = setKeys();
    if (keys.length > 1) {
      var vs = (S.st.vehicles || []).filter(function (x) { return keys.indexOf(x.key) >= 0 && x.connected; });
      var go = vs.filter(function (x) { return String(x.mode || '').toUpperCase() !== mode.toUpperCase(); });
      if (!go.length) { toast('Every vehicle in the set is already in ' + mode.toUpperCase(), 4000); return; }
      confirmHold({
        kicker: 'CONFIRM ACTION · COMMAND SET', title: label + ' · ' + go.length + ' vehicles', veh: go.map(function (x) { return x.name; }).join(', '),
        facts: vs.map(function (x) {
          var same = String(x.mode || '').toUpperCase() === mode.toUpperCase();
          return [x.name, same ? 'already ' + mode.toUpperCase() : (x.mode || '?').toUpperCase() + '  →  ' + mode.toUpperCase() + ' · batt ' + (x.battPct >= 0 ? x.battPct + '%' : '--'), same ? 'caution' : null];
        }),
        hold: 'Hold to send ' + mode.toUpperCase() + ' to ' + go.length,
        vdet: '<span class="muted">A vehicle whose firmware has no ' + esc(mode.toUpperCase()) + ' mode refuses it; the rest change.</span>',
        onConfirm: function () { go.forEach(function (x, i) { setTimeout(function () { send({ type: 'setMode', key: x.key, mode: mode }); }, i * 150); }); }
      });
      return;
    }
    var key = v.key;
    var facts = [['Mode change', (v.mode || '?').toUpperCase() + '  →  ' + mode.toUpperCase()],
      ['Distance home', fmtDist(v.distHome)],
      ['Battery', (v.battPct >= 0 ? v.battPct + '%  ' : '') + '(' + v.battV.toFixed(1) + ' V)']];
    if (/^rtl$/i.test(mode) && v.gs > 1) facts.push(['Time to home', fmtDur(v.distHome / v.gs) + ' at ' + U.s(v.gs)]);
    if (v.wpCount > 1) facts.push(['Mission', 'WP ' + v.wp + '/' + (v.wpCount - 1)]);
    confirmHold({
      title: label, veh: v.name, facts: facts, hold: 'Hold to send ' + mode.toUpperCase(),
      vdet: esc(v.firmware) + ' · sysid ' + esc(v.sysid) + '<br><span class="muted">Only this vehicle receives the command.</span>',
      onConfirm: function () { send({ type: 'setMode', key: key, mode: mode }); }
    });
  }
  function closeDialog() {
    stopHold(); $('modal').hidden = true;
    var f = hold.onCancel; hold.onCancel = null; hold.onConfirm = null;
    if (f) f();
  }
  function startHold() {
    if (hold.timer) return;
    hold.start = performance.now();
    hold.timer = setInterval(function () {
      var p = Math.min(1, (performance.now() - hold.start) / 1500);
      $('dlg-fill').style.width = (p * 100) + '%';
      $('dlg-holdtxt').textContent = hold.label + '  ' + (p * 1.5).toFixed(1) + ' s';
      if (p >= 1) { stopHold(); $('modal').hidden = true; var f = hold.onConfirm; hold.onConfirm = null; hold.onCancel = null; if (f) f(); }
    }, 30);
  }
  function stopHold() {
    if (hold.timer) { clearInterval(hold.timer); hold.timer = null; }
    $('dlg-fill').style.width = '0';
    $('dlg-holdtxt').textContent = hold.label;
  }
  var hb = $('dlg-hold');
  hb.addEventListener('pointerdown', function (e) { hb.setPointerCapture(e.pointerId); startHold(); });
  hb.addEventListener('pointerup', stopHold);
  hb.addEventListener('pointercancel', stopHold);
  $('dlg-cancel').onclick = closeDialog;
  document.addEventListener('keydown', function (e) {
    if ($('modal').hidden) return;
    if (e.key === 'Escape') closeDialog();
    if (e.code === 'Space' && !e.repeat) { e.preventDefault(); startHold(); }
  });
  document.addEventListener('keyup', function (e) { if (e.code === 'Space' && !$('modal').hidden) stopHold(); });

  // ---------------------------------------------------------------- timeline
  function renderTimeline(v, m) {
    $('tl-title').textContent = 'MISSION · ' + (v ? v.name : '--');
    var flyable = v && v.wpCount > 1 ? v.wpCount - 1 : 0;
    $('m-wp').textContent = flyable ? Math.max(0, v.wp) + '/' + flyable : '--';
    $('m-towp').textContent = v && v.wpDist > 0 ? fmtDist(v.wpDist) : '--';
    $('m-eta').textContent = v && v.wpDist > 0 && v.gs > 0.5 ? fmtDur(v.wpDist / v.gs) : '--:--';
    $('m-home').textContent = v ? fmtDist(v.distHome) : '--';
    $('m-air').textContent = v ? fmtDur(v.timeInAir) : '--:--';
    $('m-trav').textContent = v && v.distTrav >= 0 ? fmtDist(v.distTrav) : '--';
    $('m-gs').textContent = v ? U.s(v.gs, 1) : '--';

    var prof = m && m.profile || [];
    var total = prof.length ? prof[prof.length - 1].d : 0;
    var along = progressAlong(v, m);
    $('m-pct').textContent = total ? Math.round(100 * along / total) + '%' : '0%';
    drawProfile(prof, m, along);
  }

  function progressAlong(v, m) {
    if (!v || !m || !m.legs || v.wp <= 0) return 0;
    var d = 0;
    for (var i = 0; i < m.legs.length && m.legs[i].to <= v.wp; i++) {
      if (m.legs[i].to === v.wp) return Math.max(d, d + m.legs[i].len - (v.wpDist || 0));
      d += m.legs[i].len;
    }
    return d;
  }

  function drawProfile(prof, m, along) {
    profileSvg($('profile'), prof, { marks: (m && m.wpMarks) || [], legs: m && m.legs, minClearance: m && m.minClearance, along: along, empty: 'No mission loaded on the selected vehicle.' });
  }

  /** Altitude profile: terrain fill, planned line, waypoint marks, shading where a checked leg is too low. */
  function profileSvg(svg, prof, o) {
    var W = svg.clientWidth || 1000, H = svg.clientHeight || 110;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    if (!prof || prof.length < 2) {
      svg.innerHTML = '<text x="44" y="' + (H / 2) + '">' + esc(o.empty || '') + '</text>';
      return;
    }
    var L0 = 44, R = W - 4, T = o.labels ? 18 : 6, B = H - 18;
    var maxA = 0, minA = 1e9;
    prof.forEach(function (p) { maxA = Math.max(maxA, p.amsl, p.terrain); minA = Math.min(minA, p.terrain, p.amsl); });
    minA = Math.max(0, Math.floor(minA / 50) * 50 - 50); maxA = Math.ceil((maxA + 30) / 50) * 50;
    var total = prof[prof.length - 1].d || 1;
    var x = function (d) { return L0 + (R - L0) * d / total; };
    var y = function (a) { return B - (B - T) * (a - minA) / (maxA - minA || 1); };
    svg._scale = { L0: L0, R: R, T: T, B: B, minA: minA, maxA: maxA, total: total, x: x, y: y };
    var g = '';
    [minA, (minA + maxA) / 2, maxA].forEach(function (a) {
      g += '<line x1="' + L0 + '" y1="' + y(a) + '" x2="' + R + '" y2="' + y(a) + '" stroke="#1E2936"/>' +
        '<text x="0" y="' + (y(a) + 4) + '">' + U.aR(a) + '</text>';
    });
    g += '<text x="0" y="' + (H - 3) + '" class="ax-u">' + U.aL() + '</text>';
    g += '<text x="' + L0 + '" y="' + (H - 3) + '">0 ' + U.dL() + '</text><text x="' + (R - 60) + '" y="' + (H - 3) + '">' + U.dN(total).toFixed(1) + ' ' + U.dL() + '</text>';
    var terr = 'M' + x(0) + ' ' + B + prof.map(function (p) { return ' L' + x(p.d).toFixed(1) + ' ' + y(p.terrain).toFixed(1); }).join('') + ' L' + x(total) + ' ' + B + 'Z';
    g += '<path d="' + terr + '" fill="#2E3A2C"/>';
    // low clearance only on legs that are checked (not the climb-out or the landing approach)
    var low = o.minClearance || 60, ranges = [], d0 = 0;
    (o.legs || []).forEach(function (l) { if (l.checked !== false) ranges.push([d0, d0 + l.len]); d0 += l.len; });
    var inChecked = function (d) {
      if (!o.legs || !o.legs.length) return true;
      for (var i = 0; i < ranges.length; i++) if (d >= ranges[i][0] - 0.5 && d <= ranges[i][1] + 0.5) return true;
      return false;
    };
    prof.forEach(function (p, i) {
      if (i && p.amsl - p.terrain < low && inChecked(p.d) && inChecked(prof[i - 1].d))
        g += '<rect x="' + x(prof[i - 1].d) + '" y="' + T + '" width="' + Math.max(2, x(p.d) - x(prof[i - 1].d)) + '" height="' + (B - T) + '" fill="#E8B32E" fill-opacity=".16"/>';
    });
    // no line of sight to home: red tint over the stretch and a solid red strip on the ground line;
    // Fresnel-only obstruction: a lighter strip
    if (o.los) prof.forEach(function (p, i) {
      if (!i || p.los == null || p.los === 2) return;
      var x0 = x(prof[i - 1].d), w = Math.max(2, x(p.d) - x0);
      if (p.los === 0) g += '<rect x="' + x0 + '" y="' + T + '" width="' + w + '" height="' + (B - T) + '" fill="#E5484D" fill-opacity=".14"/>';
      g += '<rect x="' + x0 + '" y="' + (B - 6) + '" width="' + w + '" height="6" fill="#E5484D" fill-opacity="' + (p.los === 0 ? '.95' : '.45') + '"/>';
    });
    // within reach of an anti-UAV threat zone (range, height band and line of sight): magenta strip on top
    if (o.thr) prof.forEach(function (p, i) {
      if (!i || !p.thr || !p.thr.length) return;
      var x0 = x(prof[i - 1].d), w = Math.max(2, x(p.d) - x0);
      g += '<rect x="' + x0 + '" y="' + T + '" width="' + w + '" height="' + (B - T) + '" fill="#E05BB5" fill-opacity=".12"/>';
      g += '<rect x="' + x0 + '" y="' + T + '" width="' + w + '" height="6" fill="#E05BB5" fill-opacity=".95"/>';
    });
    g += '<polyline points="' + prof.map(function (p) { return x(p.d).toFixed(1) + ',' + y(p.amsl).toFixed(1); }).join(' ') + '" fill="none" stroke="#E0A832" stroke-width="2.5"/>';
    (o.marks || []).forEach(function (w) {
      if (o.skipHome !== false && w.seq === 0 && o.marks.length && !o.showHome) return;
      var sel = o.selSeq != null && w.seq === o.selSeq, bad = o.badSeq && o.badSeq[w.seq];
      g += '<circle data-seq="' + w.seq + '" cx="' + x(w.d) + '" cy="' + y(w.amsl) + '" r="' + (sel ? 6 : 4.5) + '" fill="' + (sel ? '#E0A832' : '#0B1017') + '" stroke="' + (bad ? '#E8B32E' : '#E0A832') + '" stroke-width="' + (bad ? 3 : 2) + '"/>';
      if (o.labels && w.seq) g += '<text x="' + (x(w.d) - 4) + '" y="' + (y(w.amsl) - 9) + '" class="pmk">' + w.seq + '</text>';
    });
    if (o.along > 0) {
      var ax = x(Math.min(total, o.along));
      g += '<line x1="' + ax + '" y1="' + T + '" x2="' + ax + '" y2="' + B + '" stroke="#E0A832" stroke-width="2"/>';
    }
    svg.innerHTML = g;
  }

  // ---------------------------------------------------------------- state in
  function onState(s) {
    var prevMissionVer = S.missionVer;
    S.st = s;
    $('offline').hidden = true;
    var v = active(s);
    renderTop(s);
    renderStrip(v);
    renderFleet(s);
    renderHealth(v);
    if (s.mission && s.mission.ver !== prevMissionVer) S.missionVer = s.mission.ver;
    renderRoute(s.mission, v ? v.wp : -1);
    takeRoutes(s);
    renderVehicles(s);
    renderLayers(s);
    renderAttitude(v);
    renderCommands(s, v);
    renderModeBar(s, v);
    renderAlerts(s.alerts);
    renderLive(s);
    renderTerrain(s.vehicles);
    renderTimeline(v, s.mission);
  }

  function dispatch(m) {
    if (!m || !m.type) return;
    if (m.type === 'state') { onState(m); stateHooks.forEach(function (f) { f(m); }); return; }
    (listeners[m.type] || []).forEach(function (f) { f(m); });
  }
  var stateHooks = [];
  /**
   * Replaces el's markup only when it differs from what we last wrote. Comparing with el.innerHTML does not work:
   * the browser re-serialises ('&quot;' in text comes back as '"', attribute order, entities), so the test never
   * matched and lists were rebuilt on every state tick, swallowing clicks on their rows and buttons.
   */
  function setHtml(el, html) {
    if (!el || el._opsHtml === html) return false;
    el._opsHtml = html;
    el.innerHTML = html;
    return true;
  }

  // ---------------------------------------------------------------- PLAN editor flyouts
  // A panel to the right of the left rail, its caret at the row it edits. Open/close is driven by
  // plan.js and zones.js (a second click on the same row closes); place() follows the row.
  function flyout(id) {
    var el = $(id), F = { anchor: null, mode: null };
    F.isOpen = function () { return el.classList.contains('open'); };
    F.open = function (anchor, mode) {
      if (anchor !== undefined) F.anchor = anchor;
      F.mode = mode || null;
      el.classList.add('open');
      F.place();
    };
    F.close = function () { el.classList.remove('open'); F.mode = null; };
    F.place = function () {
      if (!F.isOpen()) return;
      var rail = document.querySelector('.plan-left'), R = rail.getBoundingClientRect();
      var a = typeof F.anchor === 'function' ? F.anchor() : F.anchor;
      var A = a && a.offsetParent ? a.getBoundingClientRect() : null;
      var mid = A ? A.top + A.height / 2 : R.top + 60;
      mid = Math.max(R.top + 10, Math.min(R.bottom - 10, mid));     // row scrolled away: stay beside the rail
      el.style.left = Math.round((R.width > 1 ? R.right : 0) + 10) + 'px';
      var h = el.offsetHeight, top = Math.max(R.top + 4, Math.min(innerHeight - h - 10, mid - 22));
      el.style.top = Math.round(top) + 'px';
      el.querySelector('.fly-caret').style.top = Math.round(Math.max(10, Math.min(h - 22, mid - top - 6))) + 'px';
    };
    el.querySelector('.fly-x').onclick = function () { F.close(); if (F.onClose) F.onClose(); };
    addEventListener('resize', F.place);
    return F;
  }
  var flyItem = flyout('p-fly'), flyZone = flyout('z-fly'), flySurvey = flyout('s-fly'), flyLanding = flyout('l-fly');
  ['p-list', 'z-list'].forEach(function (id) { $(id).addEventListener('scroll', function () { flyItem.place(); flyZone.place(); }); });
  screenHooks.push(function (n) { if (n !== 'PLAN') { flyItem.close(); flyZone.close(); } });

  // ---------------------------------------------------------------- parameters set from a check (engineer)
  // list: [{key, name, value}], written one after the other, each confirmed by its vehicle before the next.
  var PQ = null;
  function setParams(list, done) {
    if (PQ) { toast('Parameters are already being written', 3000); return; }
    PQ = { list: list.slice(), i: 0, bad: [], done: done, t: null };
    paramNext();
  }
  function paramNext() {
    clearTimeout(PQ.t);
    if (PQ.i >= PQ.list.length) {
      var q = PQ; PQ = null;
      toast(q.bad.length ? 'Not set: ' + q.bad.join(' · ') : q.list.length + ' parameter' + (q.list.length > 1 ? 's' : '') + ' set', q.bad.length ? 9000 : 3500);
      if (q.done) q.done(q.bad);
      return;
    }
    var p = PQ.list[PQ.i];
    PQ.t = setTimeout(function () { PQ.bad.push(p.name + ': no answer'); PQ.i++; paramNext(); }, 12000);
    send({ type: 'paramSet', key: p.key, name: p.name, value: p.value });
  }
  (listeners.paramResult = listeners.paramResult || []).push(function (m) {
    var p = PQ && PQ.list[PQ.i];
    if (!p || m.name !== p.name || (m.key && m.key !== p.key)) return;
    if (!m.ok) PQ.bad.push(p.name + ' (' + (m.text || 'refused') + ')');
    PQ.i++;
    paramNext();
  });

  // shared with plan.js
  var Ops = window.Ops = {
    flyItem: flyItem, flyZone: flyZone, flySurvey: flySurvey, flyLanding: flyLanding,
    camPointOf: function (key) { var c = S.camViews && S.camViews[key]; return !!(c && !c.auto); },
    vlines: function () { return JSON.parse(JSON.stringify(VL)); }, setVlines: function (o) { setVlines(o); },
    trailMin: function () { return TRAIL_MIN; }, setTrailMin: function (m) { setTrailMin(m); },
    map: map, bearing: bearing, vectorPane: vectorPane, uprightPane: uprightPane, send: send, $: $, esc: esc, setHtml: setHtml, toast: toast, store: store, fmtDist: fmtDist, fmtDur: fmtDur,
    state: function () { return S.st; }, active: function () { return S.st ? active(S.st) : null; },
    screen: function () { return S.screen; }, setScreen: function (n) { setScreen(n); },
    on: function (type, f) { (listeners[type] = listeners[type] || []).push(f); },
    onState: function (f) { stateHooks.push(f); }, onScreen: function (f) { screenHooks.push(f); },
    confirmHold: confirmHold, profileSvg: profileSvg, planFit: null, planAddMode: null, u: U,
    fleetGroups: function () { return groupsOf((S.st && S.st.vehicles) || []); },
    setKeys: function () { return setKeys().slice(); },
    targets: function () { return targets().slice(); },
    pick: pick, vehColor: vehColor, setParams: setParams,
    onSelection: function (f) { selHooks.push(f); },
    orbitSent: orbitSent, orbitMulti: orbitMulti, missionAt: missionAt
  };

  // UNITS selectors (MAP LAYERS); a change redraws what shows units
  [['u-alt', 'alt'], ['u-spd', 'spd'], ['u-dist', 'dist']].forEach(function (x) {
    var el = $(x[0]);
    el.value = UN[x[1]];
    el.onchange = function () { U.set(x[1], el.value); };
  });
  U.onChange(function () {
    $('u-alt').value = UN.alt; $('u-spd').value = UN.spd; $('u-dist').value = UN.dist;
    if (S.st) onState(S.st);
  });

  // Mission Planner's own top bar (CONFIG, HELP) asks for a web screen
  Ops.on('goScreen', function (m) { if (m.screen === 'FLY' || m.screen === 'PLAN') setScreen(m.screen); });

  Ops.on('linkResult', function (m) { toast(m.text, m.ok ? 3000 : 7000); });
  // engineer screen opened from operator mode: the host took the PIN, now open the page-side one
  Ops.on('pinAsk', function (m) {
    PIN.mode = m.mode;
    var set = m.mode === 'set';
    $('pin-title').textContent = set ? 'Choose an engineer PIN' : 'Enter the engineer PIN';
    $('pin-why').textContent = set ? 'No engineer PIN is set on this GCS yet. Choose one (4 or more characters) and type it twice.'
      : 'Needed to ' + (PIN_FOR[m.for] || 'change engineer settings and parameters') + '. Engineer mode locks again after 10 min without input.';
    $('pin-2').hidden = !set;
    $('pin-ok').firstChild.textContent = set ? 'Set PIN' : 'Unlock';
    $('pin-err').textContent = '';
    $('pinmodal').hidden = false;
    $('pin-ok').disabled = false;
    if (m.lockSec > 0) pinWait(m.lockSec); else setTimeout(function () { $('pin-1').focus(); }, 30);
  });
  Ops.on('pinResult', function (m) {
    if (m.ok) { pinClose(); toast(m.text, 3500); return; }
    $('pin-err').textContent = m.text;
    $('pin-1').value = $('pin-2').value = '';
    var w = /again in (\d+) s|Locked for (\d+) s/.exec(m.text);
    if (w) pinWait(+(w[1] || w[2])); else $('pin-1').focus();
  });
  Ops.on('engOpen', function (m) {
    if (m.screen !== 'SIM') return;
    if (Ops.params) Ops.params.close();
    if (Ops.prefs) Ops.prefs.close();
    if (S.screen !== 'PLAN') setScreen('PLAN');
    if (Ops.simOpen) Ops.simOpen();
  });

  // ---------------------------------------------------------------- coordinate cursor
  // Thin cross across the whole visible map with WGS84, EPSG:2100 and MGRS readouts. A click on the
  // map pins the point; a click on a readout line copies it.
  var XY = { on: false, pin: null, last: null };
  function xyAdding() { return S.screen === 'PLAN' && Ops.planAddMode && Ops.planAddMode(); }
  function xyText(sys, ll) {
    if (sys === 'wgs') return OpsCoords.wgs84(ll.lat, ll.lng);
    if (sys === 'ggrs') return OpsCoords.greekGrid(ll.lat, ll.lng);
    return OpsCoords.toMgrs(ll.lat, ll.lng) || 'outside MGRS (polar)';
  }
  function xyShow(ll) {
    if (!ll) return;
    ll = ll.wrap();
    XY.last = ll;
    $('cb-wgs').textContent = xyText('wgs', ll);
    $('cb-dms').textContent = OpsCoords.wgs84Dms(ll.lat, ll.lng);
    $('cb-ggrs').textContent = xyText('ggrs', ll);
    $('cb-mgrs').textContent = xyText('mgrs', ll);
  }
  function xyCross(pt) {
    if (!pt) { $('xhair').hidden = true; return; }
    $('xhair').hidden = false;
    $('xh-h').style.top = Math.round(pt.y) + 'px';
    $('xh-v').style.left = Math.round(pt.x) + 'px';
  }
  function xyPinRender() {
    var p = !!XY.pin;
    $('xhair').classList.toggle('pinned', p);
    $('coordbox').classList.toggle('pinned', p);
    $('mapwrap').classList.toggle('xy-pinned', p);   // the cross stays on the pin: show the mouse pointer again
    $('cb-title').textContent = p ? 'PINNED POINT' : 'CURSOR';
    $('cb-unpin').hidden = !p;
    $('cb-acts').hidden = !p;
    $('cb-hint').textContent = p ? 'Click the map to move the pin · Esc to unpin · click a line to copy' : 'Click the map to pin · click a line to copy';
    if (p) { xyShow(XY.pin); xyCross(map.latLngToContainerPoint(XY.pin)); }
  }
  function setXY(on) {
    XY.on = on;
    if (!on) XY.pin = null;
    store('opsgcs.xy', on ? '1' : '0');
    $('xy').classList.toggle('on', on);
    $('xy').setAttribute('aria-pressed', on ? 'true' : 'false');
    $('mapwrap').classList.toggle('xy-on', on);
    $('coordbox').hidden = !on;
    if (!on) xyCross(null); else xyPinRender();
  }
  $('xy').onclick = function () {
    // XY and +WP both take map clicks: one at a time
    if (!XY.on && Ops.planSetAddMode && Ops.planAddMode && Ops.planAddMode()) Ops.planSetAddMode(false);
    if (!XY.on && GO.on) gotoArm(false);
    setXY(!XY.on);
    if (Ops.zones) Ops.zones.render();
  };
  Ops.xyOn = function () { return XY.on; };
  Ops.setXY = function (on) { if (XY.on !== on) setXY(on); };
  $('cb-unpin').onclick = function () { XY.pin = null; xyPinRender(); xyCross(null); };
  function xyAdd() {
    if (!XY.pin || !Ops.zones || !Ops.zones.addRoiPoint) return;
    var z = Ops.zones.addRoiPoint(XY.pin.lat, XY.pin.lng);
    toast(z ? z.name + ' added to ZONES · ROI. Ctrl+Z undoes it.' : 'An ROI is already within 10 m of this point.', 4000);
    // point used: unpin so the cross follows the pointer again for the next one
    XY.pin = null; xyPinRender(); xyCross(null);
  }
  $('cb-roi').onclick = function () { xyAdd(); };
  map.on('mousemove', function (e) {
    if (!XY.on) return;
    $('mapwrap').classList.toggle('xy-add', xyAdding());
    if (XY.pin) return;
    xyCross(e.containerPoint); xyShow(e.latlng);
  });
  map.on('mouseout', function () { if (XY.on && !XY.pin) xyCross(null); });
  map.on('move zoom viewreset resize', function () { if (XY.on && XY.pin) xyCross(map.latLngToContainerPoint(XY.pin)); });
  map.on('click', function (e) {
    if (!XY.on || xyAdding() || (Ops.zones && Ops.zones.drawing())) return;
    XY.pin = e.latlng.wrap();
    xyPinRender();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && XY.on && XY.pin) { XY.pin = null; xyPinRender(); xyCross(null); }
  });
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).catch(function () { copyFallback(t); });
    copyFallback(t);
  }
  function copyFallback(t) {
    var a = document.createElement('textarea'); a.value = t; a.style.position = 'fixed'; a.style.opacity = '0';
    document.body.appendChild(a); a.select();
    try { document.execCommand('copy'); } catch (e) { /* nothing else to try */ }
    document.body.removeChild(a);
  }
  Array.prototype.forEach.call(document.querySelectorAll('.cb-row'), function (row) {
    row.onclick = function () {
      var ll = XY.pin || XY.last;
      if (!ll) return;
      var sys = row.getAttribute('data-sys');
      var t = sys === 'wgs' ? xyText('wgs', ll) : sys === 'ggrs' ? 'EPSG:2100 ' + xyText('ggrs', ll) : 'MGRS ' + xyText('mgrs', ll);
      copyText(t);
      row.classList.add('copied'); setTimeout(function () { row.classList.remove('copied'); }, 900);
      toast('Copied ' + t);
    };
  });
  if (store('opsgcs.xy') === '1') setXY(true);

  // the host reports when the selected basemap's server fails, so a blank map always has a reason
  Ops.on('tileStatus', function (m) {
    if (m.src !== baseId) return;
    S.baseErr = m.ok ? null : m.error;
    renderLayerSummary();
    if (!m.ok) toast(basemap(m.src).label + ' is not loading (' + m.error + '). Cached areas still show; pick another basemap in MAP LAYERS.', 7000);
    else toast(basemap(m.src).label + ' is loading again.');
  });

  function boot() {
    if (bridge) {
      bridge.addEventListener('message', function (e) { dispatch(e.data); });
      $('offline').hidden = false;
      send({ type: 'hello' });
    } else if (window.OpsDemo) {
      window.OpsDemo.start(function (st) { dispatch(st); }, dispatch);
    }
    setOrient(S.orient);
    setScreen(store('opsgcs.screen') === 'PLAN' ? 'PLAN' : 'FLY');
  }
  // plan.js loads after this file and registers its hooks before boot
  window.addEventListener('DOMContentLoaded', boot);
  window.addEventListener('resize', function () { if (S.st) renderTimeline(active(S.st), S.st.mission); });
})();
