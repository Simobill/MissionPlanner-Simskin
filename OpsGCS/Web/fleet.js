/* HCDI GCS · FLEET: role profiles (fleet.json, editable outside) and which connected vehicle fills each role.
   Drag a vehicle card onto a role card (or pick the role in its list) to bind it: the host saves the binding in
   fleet.json, the vehicle takes the role's callsign everywhere and its camera footprint uses the role's sensor FOV.
   Operator screen: no PIN. */
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var $ = Ops.$, esc = Ops.esc, send = Ops.send, toast = Ops.toast;
  var F = { open: false, data: null, timer: null, drag: null };

  function place() { var tb = document.querySelector('.topbar'); if (tb) $('fleetov').style.top = tb.offsetHeight + 'px'; }
  function open(on) {
    F.open = on;
    $('fleetov').hidden = !on;
    if (on) { if (Ops.prefs) Ops.prefs.close(); if (Ops.params) Ops.params.close(); }
    document.body.classList.toggle('ov-open', on || (Ops.prefs && Ops.prefs.isOpen()) || (Ops.params && Ops.params.isOpen()));
    document.querySelectorAll('.nav-tab').forEach(function (b) {
      b.classList.toggle('active', on ? b.dataset.nav === 'FLEETS' : b.dataset.nav === Ops.screen());
    });
    clearInterval(F.timer);
    if (on) {
      place();
      send({ type: 'fleetGet' });
      F.timer = setInterval(function () { if (!F.drag) send({ type: 'fleetGet' }); }, 3000); // vehicles come and go
    }
  }
  Ops.fleet = { open: function () { open(true); }, close: function () { if (F.open) open(false); }, isOpen: function () { return F.open; } };
  $('fl-close').onclick = function () { open(false); };
  $('fl-reload').onclick = function () { send({ type: 'fleetReload' }); };
  $('fl-edit').onclick = function () { send({ type: 'fleetOpen' }); };
  $('fl-folder').onclick = function () { send({ type: 'fleetOpen', folder: true }); };
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !F.open) return;
    var t = e.target && e.target.tagName;
    if (t === 'INPUT' || t === 'SELECT') { e.target.blur(); return; }
    open(false);
  });
  window.addEventListener('resize', function () { if (F.open) place(); });

  // ---------------------------------------------------------------- render
  function num(v, unit) { return v === undefined || v === null || v === '' ? null : esc(String(v)) + (unit ? ' ' + unit : ''); }
  function chips(list, cls) {
    return (list || []).length ? (list || []).map(function (x) { return '<span class="fl-chip ' + (cls || '') + '">' + esc(typeof x === 'string' ? x : JSON.stringify(x)) + '</span>'; }).join('') : '<span class="muted">none</span>';
  }
  function sensors(list) {
    return (list || []).length ? list.map(function (s) {
      if (typeof s === 'string') return '<span class="fl-chip sen">' + esc(s) + '</span>';
      var t = s.type || 'sensor';
      var x = [s.hfovDeg ? s.hfovDeg + '° FOV' : '', s.zoom || ''].filter(Boolean).join(' · ');
      return '<span class="fl-chip sen">' + esc(t) + (x ? ' <small>' + esc(x) + '</small>' : '') + '</span>';
    }).join('') : '<span class="muted">none</span>';
  }
  function cargo(c) {
    if (!c || !c.kg) return '<span class="muted">none</span>';
    return esc(c.kg + ' kg') + (c.volumeL ? ' · ' + esc(c.volumeL + ' L') : '') + (c.release ? ' · ' + esc(c.release) : '');
  }
  function perf(r) {
    var p = [num(r.cruiseMs, 'm/s cruise'), num(r.enduranceMin, 'min'), num(r.linkRangeKm, 'km link'), num(r.ceilingM, 'm ceiling')].filter(Boolean);
    return p.length ? p.join(' · ') : '<span class="muted">not given</span>';
  }
  function vehOf(sysid) { return ((F.data && F.data.vehicles) || []).filter(function (v) { return v.sysid === sysid; })[0]; }

  function render() {
    var d = F.data || {};
    var roles = d.roles || [], veh = d.vehicles || [], binds = d.bindings || [];
    $('fl-err').hidden = !d.error;
    $('fl-err').textContent = d.error ? 'fleet.json could not be read, showing the last good copy: ' + d.error : '';
    $('fl-path').textContent = d.path ? 'File: ' + d.path + ' · edit roles there (any extra fields are kept); it reloads when saved. Starter roles are notional.' : '';
    $('fl-sum').textContent = roles.length + ' roles · ' + binds.length + ' assigned · ' + veh.length + ' connected';

    var opts = '<option value="">No role</option>' + roles.map(function (r) { return '<option value="' + esc(r.id) + '">' + esc(r.name) + '</option>'; }).join('');
    $('fl-vlist').innerHTML = veh.length ? veh.map(function (v) {
      var r = roles.filter(function (x) { return x.id === v.role; })[0];
      return '<div class="fl-v' + (v.connected ? '' : ' off') + (r ? ' bound' : ' free') + '" draggable="true" data-sys="' + v.sysid + '">' +
        '<div class="fl-vt"><b class="mono">' + esc(v.name) + '</b><span class="muted mono">SYS ' + v.sysid + ' · ' + esc(v.type) + '</span></div>' +
        '<div class="muted mono fl-vs">' + esc(v.link || '') + (v.connected ? '' : ' · no link') + '</div>' +
        '<label class="fl-vr">Role<select data-sys="' + v.sysid + '">' + opts.replace('value="' + esc(v.role || '') + '"', 'value="' + esc(v.role || '') + '" selected') + '</select></label>' +
        (r ? '<div class="fl-vrole">' + esc(r.role || '') + ' · ' + esc(r.class || '') + '</div>' : '') + '</div>';
    }).join('') : '<div class="empty">No vehicles connected. Connect a link or start SIM, then drag them here onto roles.</div>';

    $('fl-roles').innerHTML = roles.length ? roles.map(function (r) {
      var mine = binds.filter(function (b) { return b.role === r.id; });
      return '<div class="fl-role" data-role="' + esc(r.id) + '">' +
        '<div class="fl-rh"><span class="fl-tag">' + esc(r.role || '—') + '</span><b>' + esc(r.name) + '</b><span class="spacer"></span>' +
        '<span class="muted mono">' + esc(r.class || '') + (r.callsign ? ' · ' + esc(r.callsign) : '') + '</span></div>' +
        '<div class="fl-grid">' +
        '<span class="k">ISTAR</span><div>' + chips(r.istar, 'ist') + '</div>' +
        '<span class="k">SENSORS</span><div>' + sensors(r.sensors) + '</div>' +
        '<span class="k">PAYLOADS</span><div>' + chips(r.payloads, 'pay') + '</div>' +
        '<span class="k">CARGO</span><div class="mono">' + cargo(r.cargo) + '</div>' +
        '<span class="k">PERFORMANCE</span><div class="mono">' + perf(r) + '</div>' +
        (r.notes ? '<span class="k">NOTES</span><div class="muted">' + esc(r.notes) + '</div>' : '') +
        '</div>' +
        '<div class="fl-drop">' + (mine.length ? mine.map(function (b) {
          var v = vehOf(b.sysid);
          return '<span class="fl-bound' + (v && v.connected ? '' : ' off') + '" title="SYS ' + b.sysid + (v ? '' : ' · not connected now') + '"><b class="mono">' + esc(b.name || ('SYS ' + b.sysid)) + '</b>' +
            '<small class="mono">SYS ' + b.sysid + '</small><button class="fl-x" data-un="' + b.sysid + '" title="Release from this role">×</button></span>';
        }).join('') : '<span class="muted">Drop a vehicle here</span>') + '</div></div>';
    }).join('') : '<div class="empty">No roles in fleet.json. Use Edit fleet.json to add some.</div>';
  }

  // ---------------------------------------------------------------- bind / unbind
  function bind(sysid, role) {
    if (!sysid) return;
    send(role ? { type: 'fleetBind', sysid: sysid, role: role } : { type: 'fleetUnbind', sysid: sysid });
  }
  $('fl-vlist').addEventListener('change', function (e) {
    var s = e.target.closest('select[data-sys]');
    if (s) bind(+s.dataset.sys, s.value);
  });
  $('fl-roles').addEventListener('click', function (e) {
    var x = e.target.closest('[data-un]');
    if (x) bind(+x.dataset.un, '');
  });
  $('fl-vlist').addEventListener('dragstart', function (e) {
    var c = e.target.closest('.fl-v');
    if (!c) return;
    F.drag = +c.dataset.sys;
    e.dataTransfer.setData('text/plain', 'sys:' + c.dataset.sys);
    e.dataTransfer.effectAllowed = 'link';
    c.classList.add('dragging');
    document.body.classList.add('fl-dragging');
  });
  document.addEventListener('dragend', function () {
    F.drag = null;
    document.body.classList.remove('fl-dragging');
    document.querySelectorAll('.fl-v.dragging,.fl-role.over').forEach(function (n) { n.classList.remove('dragging', 'over'); });
  });
  $('fl-roles').addEventListener('dragover', function (e) {
    var r = e.target.closest('.fl-role');
    if (!r || F.drag === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'link';
    document.querySelectorAll('.fl-role.over').forEach(function (n) { if (n !== r) n.classList.remove('over'); });
    r.classList.add('over');
  });
  $('fl-roles').addEventListener('drop', function (e) {
    var r = e.target.closest('.fl-role');
    if (!r) return;
    e.preventDefault();
    var t = (e.dataTransfer.getData('text/plain') || '').replace('sys:', '');
    bind(+t || F.drag, r.dataset.role);
    r.classList.remove('over');
  });

  Ops.on('fleetData', function (m) {
    F.data = m;
    if (m.why) toast('Fleet: ' + m.why, 6000);
    else if (m.done) toast(m.done, 3000);
    var busy = document.activeElement && document.activeElement.closest && document.activeElement.closest('#fl-vlist select');
    if (F.open && F.drag === null && !(busy && !m.done)) render();
  });
})();
