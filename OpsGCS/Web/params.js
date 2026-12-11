/* HCDI GCS · PARAMETERS: the selected vehicle's parameters by subsystem, under the same top bar as every screen.
   The operator reads; changing needs the engineer PIN (padlock). Edits are kept as pending until "Write changes",
   which confirms with a hold naming the vehicle; the host checks each value against the documented range and
   options and writes it to that vehicle only. */
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var $ = Ops.$, esc = Ops.esc, send = Ops.send;
  var P = { open: false, data: null, group: 'All', q: '', chg: false, pend: {}, key: null, writing: false };

  function place() { var tb = document.querySelector('.topbar'); if (tb) $('params').style.top = tb.offsetHeight + 'px'; }
  function open(on) {
    P.open = on;
    $('params').hidden = !on;
    $('eng-params').classList.toggle('on', on);
    if (on && Ops.fleet) Ops.fleet.close();
    document.body.classList.toggle('ov-open', on || (Ops.prefs && Ops.prefs.isOpen()) || (Ops.fleet && Ops.fleet.isOpen()));
    if (on) {
      if (Ops.prefs) Ops.prefs.close();
      document.querySelectorAll('.nav-tab').forEach(function (b) { b.classList.remove('active'); });
      place();
      request();
    } else {
      document.querySelectorAll('.nav-tab').forEach(function (b) { b.classList.toggle('active', b.dataset.nav === Ops.screen()); });
    }
  }
  Ops.params = { open: function () { open(true); }, close: function () { if (P.open) open(false); }, isOpen: function () { return P.open; } };
  $('pm-close').onclick = function () { open(false); };
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !P.open) return;
    var t = e.target && e.target.tagName;
    if (t === 'INPUT' || t === 'SELECT') { e.target.blur(); return; }
    open(false);
  });
  window.addEventListener('resize', function () { if (P.open) place(); });

  function loading(text) { $('pm-loading').hidden = !text; if (text) $('pm-load-txt').textContent = text; }
  function request() {
    var a = Ops.active();
    if (a) loading('Loading the parameters of ' + a.name + '…');
    send({ type: 'paramsGet', key: a ? a.key : null });
  }
  // the selected vehicle changed or its parameters finished loading: read again
  var lastSig = '';
  Ops.onState(function (st) {
    if (!P.open) return;
    var a = (st.vehicles || []).filter(function (v) { return v.active; })[0];
    var sig = (a ? a.key : '') + '|' + st.role;
    if (sig !== lastSig) { lastSig = sig; if (a && a.key !== P.key) P.pend = {}; request(); }
  });

  // ---------------------------------------------------------------- data in
  Ops.on('paramsData', function (m) {
    P.data = m;
    P.key = m.key;
    loading(m.key && m.total > m.count ? m.name + ' is still sending parameters: ' + m.count + ' of ' + m.total + '…' : null);
    if (m.key && m.total > m.count) setTimeout(function () { if (P.open && P.data === m) request(); }, 2500);
    $('pm-veh').textContent = m.key ? m.name + ' · ' + m.fw : 'no vehicle';
    $('pm-count').textContent = m.key ? m.count + (m.total > m.count ? ' of ' + m.total + ' (still loading)' : '') + ' parameters' : '';
    render();
  });
  Ops.on('paramsProgress', function (m) {
    if (m.loading) loading(m.text);
    else { loading(null); Ops.toast(m.text, 3000); }
  });
  Ops.on('paramResult', function (m) {
    if (m.ok) delete P.pend[m.name];
    if (P.data && m.value != null) P.data.params.forEach(function (p) { if (p.n === m.name) p.v = m.value; });
    Ops.toast(m.text, m.ok ? 3500 : 7000);
    if (P.queue && P.queue.length) writeNext(); else { P.writing = false; render(); }
  });

  // ---------------------------------------------------------------- render
  function eng() { return !!(P.data && P.data.engineer); }
  function fmt(v) { return Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : String(+v.toPrecision(7)); }
  function opts(o) {
    return String(o || '').split(',').map(function (x) { var i = x.indexOf(':'); return i > 0 ? [x.slice(0, i).trim(), x.slice(i + 1).trim()] : null; })
      .filter(Boolean);
  }
  function changed(p) { return p.def != null && Math.abs(p.def - p.v) > 1e-6; }
  function shown() {
    var q = P.q.toLowerCase();
    return (P.data && P.data.params || []).filter(function (p) {
      if (P.group !== 'All' && P.group !== 'Pending' && p.g !== P.group) return false;
      if (P.group === 'Pending' && P.pend[p.n] == null) return false;
      if (P.chg && !changed(p)) return false;
      return !q || p.n.toLowerCase().indexOf(q) >= 0 || (p.dn || '').toLowerCase().indexOf(q) >= 0 || (p.d || '').toLowerCase().indexOf(q) >= 0;
    });
  }
  function render() {
    var ps = P.data && P.data.params || [], e = eng();
    $('pm-role').innerHTML = e ? 'Engineer: edit values, then <b>Write changes</b> (a hold confirms; only ' + esc(P.data && P.data.name || 'this vehicle') + ' receives them).'
      : '<span class="pf-lock" id="pm-lock">ENGINEER</span>Operator: read only. Click the padlock for the engineer PIN to change parameters.';
    if ($('pm-lock')) $('pm-lock').onclick = function () { send({ type: 'engineer' }); };
    // groups with counts
    var counts = {};
    ps.forEach(function (p) { counts[p.g] = (counts[p.g] || 0) + 1; });
    var names = Object.keys(counts).sort(function (a, b) { return a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b); });
    var np = Object.keys(P.pend).length;
    $('pm-groups').innerHTML = [['All', ps.length]].concat(np ? [['Pending', np]] : []).concat(names.map(function (n) { return [n, counts[n]]; })).map(function (g) {
      return '<button data-g="' + esc(g[0]) + '" class="' + (P.group === g[0] ? 'on' : '') + '">' + esc(g[0] === 'Pending' ? 'Pending changes' : g[0]) + '<small>' + g[1] + '</small></button>';
    }).join('');
    $('pm-write').disabled = !e || !np || P.writing;
    $('pm-write').textContent = np ? 'Write ' + np + ' change' + (np > 1 ? 's' : '') : 'Write changes';
    $('pm-refresh').disabled = !P.key;
    var rows = shown();
    if (!P.key) { $('pm-list').innerHTML = '<div class="empty">No vehicle selected. Connect a link and select a vehicle.</div>'; return; }
    if (!rows.length) { $('pm-list').innerHTML = '<div class="empty">' + (ps.length ? 'No parameter matches.' : 'No parameters yet: they load after connecting. Use "Read from vehicle".') + '</div>'; return; }
    var lim = 400;
    $('pm-list').innerHTML = '<table><thead><tr><th>NAME</th><th>VALUE</th><th>UNITS</th><th>RANGE / OPTIONS</th><th>DESCRIPTION</th></tr></thead><tbody>' +
      rows.slice(0, lim).map(function (p) {
        var cur = P.pend[p.n] != null ? P.pend[p.n] : p.v, o = opts(p.o), dis = !e || p.ro ? ' disabled' : '';
        var input = o.length
          ? '<select data-p="' + esc(p.n) + '"' + dis + '>' + o.map(function (x) { return '<option value="' + esc(x[0]) + '"' + (Math.abs(+x[0] - cur) < 1e-6 ? ' selected' : '') + '>' + esc(x[0] + ': ' + x[1]) + '</option>'; }).join('') +
            (o.some(function (x) { return Math.abs(+x[0] - cur) < 1e-6; }) ? '' : '<option selected value="' + fmt(cur) + '">' + fmt(cur) + '</option>') + '</select>'
          : '<input data-p="' + esc(p.n) + '" value="' + esc(fmt(cur)) + '" inputmode="decimal" autocomplete="off"' + dis + '>';
        var rng = p.r ? p.r.replace(/\s+/, ' … ') : (o.length ? o.length + ' options' : (p.b ? 'bitmask' : ''));
        return '<tr class="' + (P.pend[p.n] != null ? 'pend ' : '') + (changed(p) ? 'nd' : '') + '"><td class="n">' + esc(p.n) + (p.rb ? '<span class="rb" title="Takes effect after a reboot">REBOOT</span>' : '') +
          (p.dn ? '<small>' + esc(p.dn) + '</small>' : '') + '</td><td class="v">' + input + '</td><td>' + esc(p.u || '') + '</td><td class="r">' + esc(rng) +
          (p.def != null ? '<br><span class="muted">default ' + esc(fmt(p.def)) + '</span>' : '') + '</td><td class="d">' + esc(p.d || '') + '</td></tr>';
      }).join('') + '</tbody></table>' + (rows.length > lim ? '<div class="empty">' + (rows.length - lim) + ' more: narrow with a subsystem or search.</div>' : '');
  }

  $('pm-groups').onclick = function (e) { var b = e.target.closest('button'); if (b) { P.group = b.dataset.g; render(); $('pm-list').scrollTop = 0; } };
  $('pm-q').oninput = function () { P.q = this.value.trim(); render(); };
  $('pm-chg').onchange = function () { P.chg = this.checked; render(); };
  $('pm-refresh').onclick = function () { if (P.key) send({ type: 'paramsRefresh', key: P.key }); };
  $('pm-native').onclick = function () { send({ type: 'paramsNative' }); };
  $('pm-list').addEventListener('change', function (e) {
    var el = e.target.closest('[data-p]');
    if (!el) return;
    var n = el.dataset.p, v = parseFloat(el.value);
    var p = (P.data.params || []).filter(function (x) { return x.n === n; })[0];
    if (!p) return;
    if (!isFinite(v)) { Ops.toast(n + ': not a number', 3000); el.value = fmt(P.pend[n] != null ? P.pend[n] : p.v); return; }
    if (Math.abs(v - p.v) < 1e-9) delete P.pend[n]; else P.pend[n] = v;
    render();
  });
  $('pm-list').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); });

  // ---------------------------------------------------------------- write: one hold for the batch, then one by one
  $('pm-write').onclick = function () {
    var names = Object.keys(P.pend);
    if (!names.length || !P.data) return;
    var byName = {};
    P.data.params.forEach(function (p) { byName[p.n] = p; });
    var facts = names.slice(0, 12).map(function (n) { return [n, fmt(byName[n].v) + '  →  ' + fmt(P.pend[n]) + (byName[n].u ? ' ' + byName[n].u : '') + (byName[n].rb ? '  (reboot)' : '')]; });
    if (names.length > 12) facts.push(['…', (names.length - 12) + ' more']);
    Ops.confirmHold({
      kicker: 'WRITE PARAMETERS', title: names.length + ' parameter' + (names.length > 1 ? 's' : ''), veh: P.data.name,
      vdet: esc(P.data.fw) + '<br><span class="muted">Only this vehicle receives them. Each value is checked against its documented range first.</span>',
      facts: facts, hold: 'Hold to write',
      onConfirm: function () { P.queue = names.slice(); P.writing = true; render(); writeNext(); }
    });
  };
  function writeNext() {
    var n = P.queue.shift();
    if (n == null) { P.writing = false; render(); return; }
    send({ type: 'paramSet', key: P.key, name: n, value: P.pend[n] });
  }
})();
