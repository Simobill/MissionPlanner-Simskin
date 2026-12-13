// HCDI GCS · SIM panel (engineer): start ArduPilot SITL for 1–10 vehicles at a home picked on this map.
// The host downloads the build, starts one simulator per vehicle, opens a TCP link for each (they appear in
// FLEET) and streams the console. Replaces Mission Planner's SIMULATION screen.
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var $ = Ops.$, esc = Ops.esc, map = Ops.map;
  var P = {
    model: Ops.store('opsgcs.sim.model') || 'plane',
    home: null,            // {lat, lon}
    pick: false
  };
  try { P.home = JSON.parse(Ops.store('opsgcs.sim.home') || 'null'); } catch (e) { P.home = null; }
  ['ver', 'count', 'speed', 'hdg'].forEach(function (k) {
    var v = Ops.store('opsgcs.sim.' + k);
    if (v != null) $('sim-' + k).value = v;
    $('sim-' + k).addEventListener('change', function () { Ops.store('opsgcs.sim.' + k, this.value); });
  });

  var lyr = L.layerGroup(), homeMk = null;

  function open(on) {
    var st = Ops.state() || {};
    if (on && st.role !== 'ENGINEER') { Ops.toast('SIM is engineer only', 3000); return; }
    if (on && Ops.screen() !== 'FLY') Ops.setScreen('FLY');
    $('simpanel').hidden = !on;
    if (on) {
      lyr.addTo(map);
      if (!P.home) useCentre(false);
      drawHome();
      if (!logLoaded) { logLoaded = true; Ops.send({ type: 'simLogGet' }); }
      var ly = $('layers');
      if (ly && !ly.classList.contains('collapsed')) { var hd = $('layers-hd'); if (hd) hd.click(); }
    } else {
      setPick(false);
      map.removeLayer(lyr);
    }
  }
  Ops.simToggle = function () { open($('simpanel').hidden); };
  Ops.simOpen = function () { open(true); };
  $('sim-x').onclick = function () { open(false); };

  // ---------------------------------------------------------------- vehicle
  function renderModel() {
    $('sim-model').querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === P.model); });
  }
  $('sim-model').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-v]');
    if (!b) return;
    P.model = b.dataset.v;
    Ops.store('opsgcs.sim.model', P.model);
    renderModel();
  });
  renderModel();

  // ---------------------------------------------------------------- home
  function homeText() {
    $('sim-home').textContent = P.home ? P.home.lat.toFixed(6) + ', ' + P.home.lon.toFixed(6) : 'not set';
  }
  function saveHome() { Ops.store('opsgcs.sim.home', JSON.stringify(P.home)); homeText(); drawHome(); }
  function drawHome() {
    homeText();
    if (!P.home) { if (homeMk) { lyr.removeLayer(homeMk); homeMk = null; } return; }
    if (!homeMk) {
      homeMk = L.marker([P.home.lat, P.home.lon], {
        draggable: true, zIndexOffset: 900, title: 'Simulator home: drag to move',
        icon: L.divIcon({ className: '', html: '<div class="simhome-ic">S</div>', iconSize: [26, 26], iconAnchor: [13, 13] })
      }).addTo(lyr);
      homeMk.on('dragend', function () { var ll = homeMk.getLatLng(); P.home = { lat: ll.lat, lon: ll.lng }; saveHome(); });
    } else homeMk.setLatLng([P.home.lat, P.home.lon]);
  }
  function useCentre(say) {
    var c = map.getCenter();
    P.home = { lat: c.lat, lon: c.lng };
    saveHome();
    if (say) Ops.toast('Simulator home at the map centre', 2000);
  }
  function setPick(on) {
    P.pick = on;
    $('sim-pick').classList.toggle('on', on);
    $('sim-pick').textContent = on ? 'Click the map…' : 'Pick on map';
    $('map').classList.toggle('simpick', on);
    // +WP / XY take map clicks too: one at a time
    if (on && Ops.planSetAddMode) Ops.planSetAddMode(false);
    if (on && Ops.setXY) Ops.setXY(false);
  }
  $('sim-pick').onclick = function () { setPick(!P.pick); };
  // other ways to set home: the PLAN home, any zone object with a position, or typed coordinates
  function fromList() {
    var o = ['<option value="">Set home from…</option>'];
    var ph = Ops.planHome ? Ops.planHome() : null;
    if (ph) o.push('<option value="plan">PLAN home · ' + ph.lat.toFixed(5) + ', ' + ph.lon.toFixed(5) + '</option>');
    var zs = Ops.zones && Ops.zones.sharedGet ? (Ops.zones.sharedGet() || []) : [];
    var pts = zs.filter(function (z) { return isFinite(z.lat) && isFinite(z.lon); });
    if (pts.length) o.push('<optgroup label="Zone objects">' + pts.map(function (z) { return '<option value="z:' + Ops.esc(z.id) + '">' + Ops.esc(z.name || z.kind) + '</option>'; }).join('') + '</optgroup>');
    o.push('<option value="ll">Type coordinates…</option>');
    $('sim-from').innerHTML = o.join('');
  }
  fromList();
  $('sim-from').onfocus = fromList;
  $('sim-from').onmousedown = fromList;
  $('sim-from').onchange = function () {
    var v = this.value;
    $('sim-coord').hidden = v !== 'll';
    if (v === 'plan') { var ph = Ops.planHome(); if (ph) { P.home = { lat: ph.lat, lon: ph.lon }; saveHome(); Ops.toast('Simulator home at the PLAN home', 2000); } }
    else if (v.indexOf('z:') === 0) {
      var z = ((Ops.zones && Ops.zones.sharedGet()) || []).filter(function (x) { return x.id === v.slice(2); })[0];
      if (z) { P.home = { lat: z.lat, lon: z.lon }; saveHome(); Ops.toast('Simulator home at ' + (z.name || 'the zone'), 2000); }
    } else if (v === 'll') { $('sim-ll').focus(); return; }
    this.value = '';
  };
  $('sim-ll-ok').onclick = function () {
    var m = $('sim-ll').value.split(/[ ,;]+/).map(parseFloat);
    if (m.length < 2 || !isFinite(m[0]) || !isFinite(m[1]) || Math.abs(m[0]) > 90 || Math.abs(m[1]) > 180) { Ops.toast('Type latitude, longitude in degrees, e.g. 37.9364, 23.9445', 4000); return; }
    P.home = { lat: m[0], lon: m[1] };
    saveHome();
    $('sim-coord').hidden = true;
    $('sim-from').value = '';
    map.panTo([m[0], m[1]]);
  };
  $('sim-ll').onkeydown = function (e) { if (e.key === 'Enter') $('sim-ll-ok').click(); };
  map.on('click', function (e) {
    if (!P.pick || $('simpanel').hidden) return;
    P.home = { lat: e.latlng.lat, lon: e.latlng.lng };
    saveHome();
    setPick(false);
  });

  // ---------------------------------------------------------------- start / stop
  $('sim-start').onclick = function () {
    if (!P.home) { Ops.toast('Set the simulator home first', 3000); return; }
    var n = Math.max(1, Math.min(10, parseInt($('sim-count').value, 10) || 1));
    $('sim-count').value = n;
    Ops.send({
      type: 'simStart', model: P.model, version: $('sim-ver').value, lat: P.home.lat, lon: P.home.lon,
      heading: (parseInt($('sim-hdg').value, 10) || 0) % 360, count: n, speedup: parseInt($('sim-speed').value, 10) || 1,
      wipe: $('sim-wipe').checked
    });
    $('sim-status').textContent = 'Starting…';
  };
  $('sim-stop').onclick = function () { Ops.send({ type: 'simStop' }); };

  // ---------------------------------------------------------------- state and console
  var logLoaded = false, instMk = {};
  function appendLog(lines, replace) {
    var el = $('sim-log'), atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    var text = (replace ? '' : el.textContent) + lines.map(function (l) { return l + '\n'; }).join('');
    var all = text.split('\n');
    if (all.length > 401) text = all.slice(all.length - 401).join('\n');
    el.textContent = text;
    if (atEnd || replace) el.scrollTop = el.scrollHeight;
  }
  Ops.on('simLogAll', function (m) { appendLog(m.lines || [], true); });

  Ops.onState(function (st) {
    var sim = st.sim;
    if (st.simLog && st.simLog.length) appendLog(st.simLog, false);
    var eng = st.role === 'ENGINEER';
    if (!eng && !$('simpanel').hidden) open(false);
    if (!sim) return;
    var stEl = $('sim-status');
    stEl.textContent = (sim.msg || sim.phase || '') + (sim.running ? '  ·  ' + sim.instances.filter(function (i) { return i.alive; }).length + '/' + sim.instances.length + ' simulators alive' : '');
    stEl.className = 'sim-status ' + (sim.phase === 'error' ? 'error' : sim.phase === 'running' ? 'running' : '');
    var busy = ['downloading', 'starting', 'connecting'].indexOf(sim.phase) >= 0;
    $('sim-start').disabled = busy;
    $('sim-start').textContent = busy ? sim.phase.toUpperCase() + '…' : sim.running ? 'RESTART' : 'START';
    $('sim-stop').disabled = !sim.running && !busy;
    // where each simulated vehicle started
    var seen = {};
    (sim.instances || []).forEach(function (i) {
      var k = 'i' + i.i;
      seen[k] = true;
      if (!instMk[k]) instMk[k] = L.marker([i.lat, i.lon], {
        interactive: false, icon: L.divIcon({ className: '', html: '<div class="siminst-ic">' + (i.i + 1) + '</div>', iconSize: [14, 14], iconAnchor: [7, 7] })
      }).addTo(lyr);
    });
    Object.keys(instMk).forEach(function (k) { if (!seen[k]) { lyr.removeLayer(instMk[k]); delete instMk[k]; } });
  });
})();
