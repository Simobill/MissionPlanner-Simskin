/* HCDI GCS · PREFERENCES: an overlay over FLY / PLAN, open in operator mode.
   Page-side (kept per machine in local storage): units, trail length, voice.
   Host-side (prefsGet / prefsSet): map tile mode (operator), and the engineer sections, camera, terrain warning,
   link and telemetry, which the host refuses unless the role is Engineer. Their padlock asks for the PIN. */
(function () {
  'use strict';
  var Ops = window.Ops;
  if (!Ops) return;
  var $ = Ops.$, esc = Ops.esc, send = Ops.send, store = Ops.store;
  var P = { open: false, data: null, role: null };

  // ---------------------------------------------------------------- open / close
  function place() { var tb = document.querySelector('.topbar'); if (tb) $('prefs').style.top = tb.offsetHeight + 'px'; }
  function open(on) {
    P.open = on;
    $('prefs').hidden = !on;
    if (on && Ops.fleet) Ops.fleet.close();
    document.body.classList.toggle('ov-open', on || (Ops.params && Ops.params.isOpen()) || (Ops.fleet && Ops.fleet.isOpen()));
    if (on && Ops.params) Ops.params.close();
    document.querySelectorAll('.nav-tab').forEach(function (b) {
      b.classList.toggle('active', on ? b.dataset.nav === 'PREFS' : b.dataset.nav === Ops.screen());
    });
    if (on) { place(); send({ type: 'prefsGet' }); fillVoices(); }
  }
  Ops.prefs = { open: function () { open(true); }, close: function () { if (P.open) open(false); }, isOpen: function () { return P.open; } };
  $('pf-close').onclick = function () { open(false); };
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !P.open) return;
    var t = e.target && e.target.tagName;
    if (t === 'INPUT' || t === 'SELECT') { e.target.blur(); return; }
    open(false);
  });
  window.addEventListener('resize', function () { if (P.open) place(); });

  // ---------------------------------------------------------------- two groups: operational settings, then the app's own
  (function () {
    var grid = document.querySelector('#prefs .pf-grid');
    if (!grid) return;
    var OPS = ['PAUSE / HOLD LIMIT', 'SEVERAL VEHICLES', 'COMMANDS', 'TERRAIN WARNING', 'CAMERA', 'MAP DISPLAY', 'ADS-B TRAFFIC'];
    var cards = Array.prototype.slice.call(grid.querySelectorAll(':scope > .pf-card'));
    var title = function (c) { var t = c.querySelector('.pf-t'); return t ? (t.childNodes[0].textContent || '').trim().toUpperCase() : ''; };
    var mk = function (h, note) {
      var d = document.createElement('div');
      d.className = 'pf-group';
      d.innerHTML = '<h3>' + h + '</h3><span class="muted">' + note + '</span>';
      return d;
    };
    var g2 = document.createElement('div');
    g2.className = 'pf-grid';
    grid.parentNode.insertBefore(mk('OPERATIONAL', 'how the vehicles are commanded and protected'), grid);
    grid.parentNode.insertBefore(g2, grid.nextSibling);
    grid.parentNode.insertBefore(mk('APP', 'how this GCS looks, sounds, logs and connects'), g2);
    var ops = cards.filter(function (c) { return OPS.indexOf(title(c)) >= 0; }).sort(function (a, b) { return OPS.indexOf(title(a)) - OPS.indexOf(title(b)); });
    var app = cards.filter(function (c) { return OPS.indexOf(title(c)) < 0; });
    ops.forEach(function (c) { grid.appendChild(c); });
    app.forEach(function (c) { g2.appendChild(c); });
  })();

  // ---------------------------------------------------------------- several vehicles (applied by the host)
  var MV = { spacing: 100, step: 15, startSec: 60 };
  try { var sm = JSON.parse(store('opsgcs.multi') || 'null'); if (sm) Object.keys(MV).forEach(function (k) { if (sm[k] != null) MV[k] = +sm[k]; }); } catch (e) { /* defaults */ }
  function sendMV() { store('opsgcs.multi', JSON.stringify(MV)); send({ type: 'multiPrefs', spacing: MV.spacing, step: MV.step, startSec: MV.startSec }); Ops.multi = MV; if (Ops.planGapChanged) Ops.planGapChanged(); }
  [['mv-spacing', 'spacing'], ['mv-step', 'step'], ['mv-start', 'startSec']].forEach(function (p) {
    var el = $(p[0]);
    el.value = MV[p[1]];
    el.onchange = function () { var n = +el.value; if (isFinite(n) && n >= 0) { MV[p[1]] = n; sendMV(); } else el.value = MV[p[1]]; };
  });
  sendMV();
  /** The START interval from a PLAN check or a fleet survey: the same figure as here. */
  Ops.setStartGap = function (sec) { MV.startSec = sec; $('mv-start').value = sec; sendMV(); Ops.toast('START interval ' + sec + ' s (PREFERENCES · SEVERAL VEHICLES)', 4000); };

  // ---------------------------------------------------------------- command table (host: CommandTable)
  $('ct-edit').onclick = function () { send({ type: 'cmdTableOpen' }); };
  $('ct-folder').onclick = function () { send({ type: 'cmdTableOpen', folder: true }); };
  $('ct-reload').onclick = function () { send({ type: 'cmdTableReload' }); };
  Ops.on('cmdTable', function (m) {
    $('ct-path').textContent = m.path || 'commands.json';
    $('ct-tag').textContent = (m.verbs || []).length + ' verbs';
    $('ct-err').hidden = !m.error;
    $('ct-err').textContent = m.error ? 'Not loaded, the last good table is in use: ' + m.error : '';
    if (m.done) Ops.toast(m.done, 3500);
  });
  setTimeout(function () { send({ type: 'cmdTableGet' }); }, 0);

  // ---------------------------------------------------------------- map tiles folder (host: TileStore)
  $('tl-pick').onclick = function () { send({ type: 'tilesPick' }); };
  $('tl-clear').onclick = function () { send({ type: 'tilesClear' }); };
  $('tl-src').onchange = function () { send({ type: 'tilesSet', source: this.value }); };
  $('tl-cache').onchange = function () { send({ type: 'tilesSet', cache: this.checked }); };
  Ops.on('tilesData', function (m) {
    $('tl-folder').textContent = m.folder ? m.folder + (m.exists ? '' : ' (not found)') : 'No folder';
    $('tl-tag').textContent = m.folder ? (m.sources.length + ' offline source' + (m.sources.length === 1 ? '' : 's')) : '';
    $('tl-clear').disabled = !m.folder;
    $('tl-src').innerHTML = m.sources.length ? m.sources.map(function (x) { return '<option value="' + Ops.esc(x.id) + '">' + Ops.esc(x.label) + ' · ' + Ops.esc(x.kind) + '</option>'; }).join('')
      : '<option value="">None found</option>';
    $('tl-src').disabled = !m.sources.length;
    $('tl-src').value = m.source && m.sources.some(function (x) { return x.id === m.source; }) ? m.source : (m.sources[0] ? m.sources[0].id : '');
    $('tl-cache').checked = !!m.cache;
    $('tl-cache').disabled = !m.folder;
    if (m.done) Ops.toast(m.done, 4000);
  });

  // ---------------------------------------------------------------- hold limit (kept here, applied by the host)
  var HL = { min: 10, batt: 30, act: 'ask' };
  try { var sh = JSON.parse(store('opsgcs.hold') || 'null'); if (sh) Object.keys(HL).forEach(function (k) { if (sh[k] != null) HL[k] = sh[k]; }); } catch (e) { /* defaults */ }
  function sendHL() { store('opsgcs.hold', JSON.stringify(HL)); send({ type: 'holdPrefs', min: +HL.min, batt: +HL.batt, act: HL.act }); }
  [['hl-min', 'min'], ['hl-batt', 'batt'], ['hl-act', 'act']].forEach(function (p) {
    var el = $(p[0]);
    el.value = String(HL[p[1]]);
    el.onchange = function () { HL[p[1]] = p[1] === 'act' ? el.value : +el.value; sendHL(); };
  });
  sendHL();

  // ---------------------------------------------------------------- units and trails (page-side)
  var tr = $('pf-trail');
  tr.value = String(Ops.trailMin ? Ops.trailMin() : 15);
  tr.onchange = function () { if (Ops.setTrailMin) Ops.setTrailMin(+tr.value); };

  // ---------------------------------------------------------------- voice (Web Speech API: the Windows voices, offline)
  var V = { on: false, voice: '', lvl: 3, terr: true, rate: 1, vol: 1 };
  try { var sv = JSON.parse(store('opsgcs.voice') || 'null'); if (sv) Object.keys(V).forEach(function (k) { if (sv[k] != null) V[k] = sv[k]; }); } catch (e) { /* defaults */ }
  var synth = window.speechSynthesis || null;
  function saveV() { store('opsgcs.voice', JSON.stringify(V)); }
  function voices() { return synth ? synth.getVoices() : []; }
  function fillVoices() {
    var sel = $('vo-voice'), list = voices();
    if (!synth) {
      sel.innerHTML = '<option>not available</option>'; sel.disabled = true;
      $('vo-note').textContent = 'Speech is not available in this web view.';
      return;
    }
    sel.innerHTML = '<option value="">System default</option>' + list.map(function (v) {
      return '<option value="' + esc(v.name) + '"' + (v.name === V.voice ? ' selected' : '') + '>' + esc(v.name + ' · ' + v.lang) + (v.localService ? '' : ' · ONLINE') + '</option>';
    }).join('');
    voiceUi();
    if (!list.length) { $('vo-note').textContent = 'No voices on this PC: add one in Windows Settings → Time & language → Speech.'; return; }
    var gr = list.some(function (v) { return /^el/i.test(v.lang); });
    $('vo-note').innerHTML = list.length + ' voice' + (list.length === 1 ? '' : 's') + ' on this PC.' +
      (gr ? '' : ' No Greek voice installed: add the Greek speech pack in Windows Settings → Time &amp; language → Speech.') +
      ' Voices marked ONLINE send the text to a cloud service.';
  }
  if (synth && 'onvoiceschanged' in synth) synth.onvoiceschanged = function () { if (P.open) fillVoices(); };
  $('vo-on').checked = !!V.on;
  $('vo-lvl').value = String(V.lvl);
  $('vo-terr').checked = !!V.terr;
  $('vo-rate').value = V.rate;
  $('vo-vol').value = V.vol;
  // B17 (18 Dec): the other voice controls follow "Speak alerts"; Test needs a voice to speak with
  function voiceUi() {
    var none = !synth || !voices().length;
    ['vo-voice', 'vo-lvl', 'vo-terr', 'vo-rate', 'vo-vol'].forEach(function (id) { $(id).disabled = !V.on || (id === 'vo-voice' && !synth); });
    $('vo-test').disabled = none;
    $('vo-test').title = none ? 'No voice on this PC: install a Windows speech voice first' : 'Speaks a short sentence with these settings';
  }
  voiceUi();
  if (synth && 'onvoiceschanged' in synth) { var vch = synth.onvoiceschanged; synth.onvoiceschanged = function () { if (vch) vch(); voiceUi(); }; }
  $('vo-on').onchange = function () { V.on = this.checked; saveV(); voiceUi(); if (V.on) markSeen(Ops.state()); };
  $('vo-voice').onchange = function () { V.voice = this.value; saveV(); };
  $('vo-lvl').onchange = function () { V.lvl = +this.value; saveV(); };
  $('vo-terr').onchange = function () { V.terr = this.checked; saveV(); };
  $('vo-rate').onchange = function () { V.rate = +this.value; saveV(); };
  $('vo-vol').onchange = function () { V.vol = +this.value; saveV(); };
  $('vo-test').onclick = function () { say('HCDI GCS. Voice alerts are ' + (V.on ? 'on' : 'off') + '.', true); };

  function clean(t) { return String(t || '').replace(/·/g, ',').replace(/\s+/g, ' ').replace(/\bm\b/g, 'metres').replace(/\bs\b/g, 'seconds'); }
  function say(text, force) {
    if (!synth || (!V.on && !force)) return;
    var u = new SpeechSynthesisUtterance(clean(text));
    var v = voices().filter(function (x) { return x.name === V.voice; })[0];
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = V.rate; u.volume = V.vol;
    synth.speak(u);
  }
  Ops.say = say;

  // new alerts at or above the chosen level are spoken once; what was on the list when voice came on is not
  var seen = {}, seeded = false;
  function akey(a) { return a.veh + '|' + a.t + '|' + a.text; }
  function markSeen(st) { (st && st.alerts || []).forEach(function (a) { seen[akey(a)] = 1; }); seeded = true; }
  var terrLast = 0;
  Ops.onState(function (st) {
    if (P.open && P.role !== st.role) { P.role = st.role; send({ type: 'prefsGet' }); }
    if (!seeded) { markSeen(st); return; }
    if (!V.on) return;
    var fresh = (st.alerts || []).filter(function (a) { return !seen[akey(a)]; });
    fresh.forEach(function (a) { seen[akey(a)] = 1; });
    fresh.filter(function (a) { return a.level >= V.lvl && !/^(Sent|Clear)/.test(a.text); }).reverse().slice(-3).forEach(function (a) {
      say((a.veh && a.veh !== 'GCS' ? a.veh + '. ' : '') + a.text);
    });
    if (V.terr) {
      var hot = (st.vehicles || []).filter(function (v) { return v.terrWarn && v.terrWarn.lvl !== 'caution'; });
      if (hot.length && Date.now() - terrLast > 8000) {
        terrLast = Date.now();
        if (synth && !synth.speaking) say('Terrain. ' + hot.map(function (v) { return v.name; }).join(', '));
      }
    }
  });

  // ---------------------------------------------------------------- vehicles on the map (page-side)
  var VL = Ops.vlines ? Ops.vlines() : null;
  if (VL) {
    $('vl-cog').checked = VL.cog; $('vl-nav').checked = VL.nav; $('vl-turn').checked = VL.turn; $('vl-fade').checked = VL.fade; $('vl-sec').value = String(VL.sec);
    ['cog', 'nav', 'turn', 'fade'].forEach(function (k) { $('vl-' + k).onchange = function () { VL[k] = this.checked; Ops.setVlines(VL); }; });
    $('vl-sec').onchange = function () { VL.sec = +this.value; Ops.setVlines(VL); };
  }

  // ---------------------------------------------------------------- host settings
  function val(id) { return $(id).value.trim(); }
  function num(id) { var n = parseFloat(val(id)); return isFinite(n) ? n : null; }
  Ops.on('prefsData', function (m) {
    P.data = m;
    var eng = !!m.engineer;
    $('pf-role').textContent = eng ? 'Engineer: every section can be changed' : 'Operator: sections marked ENGINEER need the engineer PIN (click the padlock)';
    document.querySelectorAll('.pf-card.eng').forEach(function (c) {
      c.classList.toggle('locked', !eng);
      c.querySelectorAll('input,select,button').forEach(function (el) { el.disabled = !eng; });
    });
    var mm = $('mp-mode');
    mm.innerHTML = (m.map.modes || []).map(function (x) { return '<option' + (x === m.map.mode ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    var setv = function (id, v) { if (document.activeElement !== $(id)) $(id).value = v == null ? '' : v; };
    setv('cm-fov', Math.round(m.camera.fov * 10) / 10);
    $('cm-specs').checked = !!m.camera.specs;
    setv('cm-range', Math.round(m.camera.maxRange));
    $('tw-on').checked = !!m.terrain.enabled;
    setv('tw-look', m.terrain.lookahead); setv('tw-warn', m.terrain.warn); setv('tw-clr', m.terrain.clearance);
    if (document.activeElement !== $('tw-esc')) $('tw-esc').value = m.terrain.escape || ''; setv('tw-escs', m.terrain.escapeSec);
    setv('lk-id', m.link.gcsId);
    ['attitude', 'position', 'status', 'rc', 'sensors'].forEach(function (k) { setv('rt-' + k, m.link.rates[k]); });
    if (m.traffic) {
      $('tr-on').checked = !!m.traffic.enabled;
      setv('tr-server', m.traffic.server); setv('tr-port', m.traffic.port);
      $('tr-port').disabled = /^https?:/i.test(m.traffic.server || '');
      $('tr-tag').textContent = /^https?:/i.test(m.traffic.server || '') ? 'ONLINE source' : 'local receiver';
    }
    if (m.connect) { $('cn-wps').checked = !!m.connect.loadWps; $('cn-pbg').checked = !!m.connect.paramsBg; $('cn-reset').checked = !!m.connect.resetOnConnect; $('cn-slow').checked = !!m.connect.slow; }
    if (m.files) $('lg-dir').value = m.files.logs || '';
    $('pf-foot').textContent = 'Camera and terrain settings are kept in ' + (m.files && m.files.prefs || 'opsgcs-prefs.json') +
      '; link, telemetry and map settings in Mission Planner\'s own settings. Units, trails and voice are kept on this PC\'s web view.';
  });
  Ops.on('prefsResult', function (m) { Ops.toast(m.text, m.ok ? 3500 : 6000); });
  function trSend() { send({ type: 'prefsSet', section: 'traffic', values: { enabled: $('tr-on').checked, server: val('tr-server'), port: val('tr-port') } }); }
  $('tr-on').onchange = trSend;
  $('tr-save').onclick = trSend;
  $('tr-server').oninput = function () { $('tr-port').disabled = /^https?:/i.test(this.value.trim()); };
  $('lg-open').onclick = function () { send({ type: 'prefsSet', section: 'openLogs', values: {} }); };
  $('mp-mode').onchange = function () { send({ type: 'prefsSet', section: 'map', values: { mode: this.value } }); };
  document.querySelectorAll('[data-save]').forEach(function (b) {
    b.onclick = function () {
      var s = b.dataset.save, v;
      if (s === 'camera') v = { fov: num('cm-fov'), specs: $('cm-specs').checked, maxRange: num('cm-range') };
      if (s === 'terrain') v = { enabled: $('tw-on').checked, lookahead: num('tw-look'), warn: num('tw-warn'), clearance: num('tw-clr'), escape: $('tw-esc').value.trim(), escapeSec: num('tw-escs') };
      if (s === 'connect') v = { loadWps: $('cn-wps').checked, paramsBg: $('cn-pbg').checked, resetOnConnect: $('cn-reset').checked, slow: $('cn-slow').checked };
      if (s === 'link') {
        v = { gcsId: num('lk-id'), rates: {} };
        ['attitude', 'position', 'status', 'rc', 'sensors'].forEach(function (k) { v.rates[k] = num('rt-' + k); });
      }
      send({ type: 'prefsSet', section: s, values: v });
    };
  });
  // padlock: ask for the PIN (the host's dialog); the role change comes back in the state and the sections unlock
  document.querySelectorAll('.pf-lock').forEach(function (l) {
    l.title = 'Engineer only. Click to enter the engineer PIN.';
    l.onclick = function () { if (P.data && !P.data.engineer) send({ type: 'engineer' }); };
  });
})();
