// HCDI GCS · FLY command panel: arm / disarm with the engineer override, and the SET rows (waypoint, takeoff, speed,
// altitude, orbit radius, return altitude) with the present value beside each box. Every action goes through the
// hold-to-confirm dialog and names its vehicle; the host re-checks the same rules (Core/FlightActions.cs) and decides.
(function () {
  'use strict';
  var Ops = window.Ops, $ = Ops.$, esc = Ops.esc, U = Ops.u;
  var LIM = { takeoff: [2, 300], speed: [1, 60], alt: [5, 3000] };
  var pending = {};   // act -> time sent, until actionResult (or 8 s)

  // ---------------------------------------------------------------- static markup (built once: inputs keep focus)
  $('armrow').innerHTML =
    '<div class="armstate" id="a-state"><span class="lbl">STATE</span><b id="a-statetxt">NO VEHICLE</b></div>' +
    '<button class="armbtn" id="a-arm" data-act="arm" disabled>ARM</button><button class="armbtn disarm" id="a-disarm" data-act="disarm" disabled>DISARM</button>' +
    '<label class="ovr" id="ovr-row"><input type="checkbox" id="a-override"> ENGINEER OVERRIDE <span id="ovr-note"></span></label>' +
    '<div class="engacts" id="engacts" hidden><button id="a-reboot" data-act="reboot">REBOOT</button><button id="a-calBaro" data-act="calBaro">CAL BARO</button></div>';

  function row(id, label, input, btn) {
    return '<div class="actrow" id="r-' + id + '"><label class="k" for="i-' + id + '">' + label + '</label><span class="now mono" id="n-' + id + '">--</span><span class="in">' + input + '</span>' +
      '<button id="a-' + id + '" data-act="' + id + '">' + btn + '</button></div>';
  }
  // inputs show the chosen display unit; the value is kept in SI (opsgcs.act.<id>.si)
  var KIND = { takeoff: 'a', speed: 's', alt: 'a', orbitRadius: 'a', rtlAlt: 'a' }, DEF = { takeoff: 30, speed: 15, alt: 100, orbitRadius: 80, rtlAlt: 100 };
  function siOf(id) { var v = parseFloat(Ops.store('opsgcs.act.' + id + '.si')); return isFinite(v) ? v : DEF[id]; }
  function shown(id) { var v = siOf(id); return KIND[id] === 'a' ? Math.round(U.aN(v)) : Math.round(U.sN(v) * 10) / 10; }
  function unitOf(id) { return KIND[id] === 'a' ? U.aL() : U.sL(); }
  function num(id) {
    return '<input id="i-' + id + '" type="number" inputmode="decimal" step="any" value="' + esc(shown(id)) + '">' +
      '<span class="u" id="au-' + id + '">' + unitOf(id) + '</span>';
  }
  $('acts').innerHTML =
    '<div class="cp-h actrow"><span class="k">SET</span><span class="now">NOW</span><span class="in">NEW</span><span></span></div>' +
    row('setWp', 'WP', '<select id="i-setWp"></select>', 'SET') +
    row('takeoff', 'TAKEOFF', num('takeoff'), 'GO') +
    row('alt', 'ALT', num('alt'), 'SET') +
    row('speed', 'SPEED', num('speed'), 'SET') +
    row('orbitRadius', 'ORBIT R', num('orbitRadius'), 'SET') +
    row('rtlAlt', 'RTL ALT', num('rtlAlt'), 'SET');

  // ---------------------------------------------------------------- engineer override: one tick turns ARM / DISARM into their
  // forced versions. It lasts for one command: sent, another selection or the engineer lock takes the tick off.
  var OV = { on: false, sel: '', ask: 0 };
  function setOverride(on) { OV.on = on; $('a-override').checked = on; }
  $('a-override').addEventListener('change', function () {
    var on = this.checked;
    if (on && (Ops.state() || {}).role !== 'ENGINEER') { setOverride(false); OV.ask = Date.now(); Ops.send({ type: 'engineer' }); return; }   // the PIN prompt; right PIN: ticked
    setOverride(on);
    render();
  });
  function overrideTick(s) {
    var eng = !!(s && s.role === 'ENGINEER'), sel = tgts().map(function (v) { return v.key; }).join(',');
    if (OV.ask) {
      if (eng) { OV.ask = 0; setOverride(true); }
      else if (Date.now() - OV.ask > 2000 && $('pinmodal').hidden) OV.ask = 0;   // PIN prompt closed without it
    } else if (OV.on && (!eng || sel !== OV.sel)) setOverride(false);
    OV.sel = sel;
    $('ovr-row').classList.toggle('on', OV.on);
    $('ovr-note').textContent = OV.on ? 'next command is forced' : eng ? '' : 'PIN';
    $('engacts').hidden = !OV.on;
  }
  /** What is on the vehicle(s) now, beside the box: one figure, or lowest–highest for a selection. */
  function nowOf(id, v) {
    var set = v.settings || {};
    switch (id) {
      case 'setWp': return v.wpCount > 1 ? v.wp : null;
      case 'speed': return Math.round(U.sN((v.vclass === 'Plane' ? +v.as : +v.gs) || 0) * 10) / 10;
      case 'alt': case 'takeoff': return Math.round(U.aN(+v.alt || 0));
      default: return set[id] != null ? Math.round(U.aN(+set[id])) : null;
    }
  }
  function renderNow(id, tg) {
    var a = tg.map(function (v) { return nowOf(id, v); }).filter(function (x) { return x != null && isFinite(x); });
    var lo = Math.min.apply(null, a), hi = Math.max.apply(null, a), el = $('n-' + id), v = tg[0], set = v && v.settings || {};
    el.textContent = !a.length ? '--' : id === 'setWp' && tg.length > 1 ? 'mixed' : lo === hi ? String(lo) : lo + '–' + hi;
    el.title = !a.length ? (id === 'setWp' ? 'no mission on the vehicle' : 'not known yet') : tg.length > 1 ? tg.map(function (x) { var n = nowOf(id, x); return x.name + ' ' + (n == null ? '--' : n); }).join(' · ')
      : id === 'speed' ? (v.vclass === 'Plane' ? 'airspeed now' : 'ground speed now') : id === 'alt' || id === 'takeoff' ? 'height above home now' : id === 'setWp' ? 'waypoint it is flying to' : (set[id + 'Param'] || '') + ' on the vehicle';
  }

  ['takeoff', 'speed', 'alt', 'orbitRadius', 'rtlAlt'].forEach(function (k) {
    $('i-' + k).addEventListener('change', function () { var v = valueOf(k); if (isFinite(v)) Ops.store('opsgcs.act.' + k + '.si', String(v)); });
    $('i-' + k).addEventListener('keydown', function (e) { if (e.key === 'Enter') $('a-' + k).click(); });
  });

  // ---------------------------------------------------------------- rules (mirror of FlightActions.Check; the host decides)
  // Commands go to the targets (15 Dec): every ticked vehicle when two or more are selected in the fleet, else the
  // focused one. Each vehicle is checked on its own; the confirm lists who gets it and who is skipped, and why.
  function tgts() {
    var t = Ops.targets ? Ops.targets() : [Ops.active()];
    return t.filter(function (v) { return v && v.connected; });
  }
  function ctx(v0) {
    var s = Ops.state(), v = v0 || Ops.active();
    if (!s || !v || !v.connected) return null;
    return { v: v, cls: v.vclass || 'Other', armed: !!v.armed, inAir: !!v.inAir, mode: (v.mode || '').toUpperCase(), count: v.wpCount || 0, eng: s.role === 'ENGINEER' };
  }
  function range(val, lim, what, unit) {
    if (isFinite(val) && val >= lim[0] && val <= lim[1]) return null;
    var f = unit === 'm/s' ? function (x) { return U.s(x, U.sL() === 'm/s' ? 0 : 1); } : function (x) { return U.a(x); };
    return what + ' must be ' + f(lim[0]) + ' to ' + f(lim[1]);
  }
  function why(act, val, force, c) {
    if (!c) return 'no vehicle connected';
    if ((act === 'reboot' || act === 'calBaro') && !c.eng) return 'engineer only';
    if (force && !c.eng) return 'force is engineer only';
    switch (act) {
      case 'arm': return c.armed ? 'already armed' : null;
      case 'disarm':
        if (!c.armed) return 'already disarmed';
        return c.inAir && !force ? 'vehicle looks airborne; land first (engineer: force disarm)' : null;
      case 'takeoff':
        if (c.cls !== 'Copter') return c.cls === 'Plane' ? 'Plane: use TAKEOFF mode or a mission starting with TAKEOFF' : 'takeoff is for multirotors';
        if (!c.armed) return 'arm first';
        if (c.inAir) return 'already airborne';
        return range(val, LIM.takeoff, 'takeoff altitude', 'm');
      case 'missionStart':
        if (c.count < 2) return 'no mission on the vehicle';
        return c.armed ? null : 'arm first';
      case 'setWp':
        if (c.count < 2) return 'no mission on the vehicle';
        return val >= 1 && val <= c.count - 1 ? null : 'waypoint must be 1 to ' + (c.count - 1);
      case 'speed': return range(val, LIM.speed, 'speed', 'm/s');
      case 'alt':
        if (c.cls === 'Rover') return 'no altitude on a rover or boat';
        if (c.cls === 'Copter' && c.mode !== 'GUIDED') return 'Copter: altitude change works in GUIDED; switch mode first';
        if (!c.armed) return 'arm first';
        return range(val, LIM.alt, 'altitude', 'm');
      case 'reboot': case 'calBaro': return c.armed ? 'disarm first' : null;
      case 'orbitRadius': return range(val, [10, 5000], 'orbit radius', 'm');
      case 'rtlAlt': return c.cls === 'Rover' ? 'no return altitude on a rover or boat' : range(val, [10, 3000], 'return altitude', 'm');
      case 'gimbalLock': case 'gimbalFollow': return null;
    }
    return 'unknown action';
  }
  function valueOf(act) {
    if (act === 'setWp') return +$('i-setWp').value;
    var i = $('i-' + act);
    if (!i) return 0;
    var v = parseFloat(i.value);
    return KIND[act] === 'a' ? U.aIn(v) : U.sIn(v);
  }

  // ---------------------------------------------------------------- render (each state tick: only states and titles change)
  var wpSig = '';
  function render() {
    var c = ctx(), now = Date.now();
    Object.keys(pending).forEach(function (k) { if (now - pending[k] > 8000) delete pending[k]; });

    var s = Ops.state(), tg = tgts();
    overrideTick(s);
    var nArm = tg.filter(function (v) { return v.armed; }).length, mixed = nArm > 0 && nArm < tg.length;
    var st = $('a-state');
    st.classList.toggle('armed', nArm > 0);
    st.classList.toggle('disarmed', tg.length > 0 && !nArm);
    $('a-statetxt').textContent = !tg.length ? 'NO VEHICLE' : mixed ? 'MIXED' : nArm ? (tg.every(function (v) { return v.inAir; }) ? 'IN AIR' : 'ARMED') : 'DISARMED';
    ['arm', 'disarm'].forEach(function (k) {
      var b = $('a-' + k);
      b.dataset.force = OV.on ? '1' : '';
      b.dataset.base = (OV.on ? 'FORCE ' : '') + k.toUpperCase();
      b.classList.toggle('force', OV.on);
      setBtn(b, k, OV.on, c);
    });

    // WP list follows the vehicle's mission (home is item 0 and is not offered)
    var m = s && s.mission, n = c ? c.count : 0;
    var sig = (c ? c.v.key : '') + '#' + n + '#' + (m ? m.ver : '') + '#' + U.aL();
    if (sig !== wpSig) {
      wpSig = sig;
      var alt = {};
      (m && m.items || []).forEach(function (it) { if (it.seq) alt[it.seq] = it.alt; });
      var sel = $('i-setWp'), keep = sel.value, html = '';
      for (var i = 1; i < n; i++) html += '<option value="' + i + '">WP ' + i + (alt[i] != null ? ' · ' + U.a(alt[i]) : '') + '</option>';
      sel.innerHTML = html || '<option value="">no mission</option>';
      if (keep && +keep < n) sel.value = keep;
      else if (c && c.v.wp >= 1 && c.v.wp < n) sel.value = String(c.v.wp);
    }
    $('i-setWp').disabled = !c || n < 2;

    // TAKEOFF and ALT share a line: a copter on the ground takes off, everything else changes altitude
    var ground = tg.some(function (v) { return v.vclass === 'Copter' && !v.inAir; }), rover = tg.length > 0 && tg.every(function (v) { return v.vclass === 'Rover'; });
    $('r-takeoff').hidden = !ground;
    $('r-alt').hidden = rover || (ground && !tg.some(function (v) { return v.inAir || v.vclass === 'Plane'; }));
    $('r-orbitRadius').hidden = $('r-rtlAlt').hidden = rover;
    ['setWp', 'takeoff', 'speed', 'alt', 'orbitRadius', 'rtlAlt'].forEach(function (k) { setBtn($('a-' + k), k, false, c); renderNow(k, tg); });
    if (OV.on) { setBtn($('a-reboot'), 'reboot', false, c); setBtn($('a-calBaro'), 'calBaro', false, c); }
  }
  // Disabled only when the vehicle state rules it out; a bad number is reported on press instead.
  function setBtn(b, act, force, c) {
    if (!b.dataset.base) b.dataset.base = b.textContent;
    var tg = tgts(), val = valueOf(act);
    if (tg.length > 1) {
      // waypoint numbers belong to one vehicle's mission: never sent to several at once
      var can = act === 'setWp' ? [] : tg.filter(function (v) { var w = why(act, val, force, ctx(v)); return !(w && !/ must be /.test(w)); });
      b.disabled = !can.length;
      b.textContent = b.dataset.base;
      b.title = (can.length ? 'Goes to ' + can.map(function (v) { return v.name; }).join(', ') : 'None of the selected vehicles can take it') +
        (can.length < tg.length ? '. Skipped: ' + tg.filter(function (v) { return can.indexOf(v) < 0; }).map(function (v) { return v.name + ' (' + why(act, val, force, ctx(v)) + ')'; }).join(', ') : '');
      b.classList.add('multi');
    } else {
      var w = why(act, val, force, c);
      var blocking = w && !/ must be /.test(w);
      b.disabled = !!blocking;
      b.title = blocking ? w : '';
      b.textContent = b.dataset.base;
      b.classList.remove('multi');
    }
    b.classList.toggle('actpend', !!pending[act + (force ? '!' : '')]);
  }
  // ---------------------------------------------------------------- press → confirm → send
  document.getElementById('app').addEventListener('click', function (e) {
    var b = e.target.closest('#armrow button[data-act], #acts button[data-act]');
    if (!b || b.disabled) return;
    var act = b.dataset.act, force = b.dataset.force === '1', c = ctx(), val = valueOf(act);
    if (tgts().length > 1) { confirmMulti(act, val, force); return; }
    var w = why(act, val, force, c);
    if (w) { Ops.toast(w, 4000); return; }
    confirmAction(act, val, force, c);
  });

  /** Any ACTIONS or engineer command for the selection: one row per vehicle (what it gets, or why it is skipped), one hold. */
  function confirmMulti(act, val, force) {
    var vs = tgts(), go = [], facts = [];
    if (act === 'setWp') { Ops.toast('Waypoint numbers differ between missions: select one vehicle to set its waypoint', 5000); return; }
    var bad = why(act, val, force, ctx(vs[0]));
    if (bad && / must be /.test(bad)) { Ops.toast(bad, 4000); return; }
    vs.forEach(function (v) {
      var c = ctx(v), w = why(act, val, force, c);
      if (!w) go.push(v);
      facts.push([v.name, w ? 'skipped: ' + w : detailFor(act, val, c), w ? 'caution' : (force && act === 'disarm' && c.inAir ? 'warning' : null)]);
    });
    if (!go.length) { Ops.toast('None of the selected vehicles can take it: ' + facts.map(function (f) { return f[0] + ' ' + f[1]; }).join('; '), 6000); return; }
    var lbl = label(act, val, force);
    Ops.confirmHold({
      kicker: (force || act === 'reboot' || act === 'calBaro' ? 'CONFIRM · ENGINEER · ' : 'CONFIRM ACTION · ') + 'SELECTED ' + vs.length,
      title: lbl + ' → ' + go.length + ' of ' + vs.length, veh: go.map(function (v) { return v.name; }).join(', '),
      facts: facts, hold: 'Hold to send to ' + go.length + ' vehicle' + (go.length > 1 ? 's' : ''),
      vdet: '<span class="muted">Each vehicle gets its own command on its own link. A vehicle that refuses is reported in ALERTS; the rest go ahead.</span>',
      onConfirm: function () {
        if (force) setOverride(false);
        pending[act + (force ? '!' : '')] = Date.now();
        go.forEach(function (v, i) {
          setTimeout(function () {
            var m = { type: 'action', key: v.key, act: act, force: force };
            if (KIND[act] || act === 'setWp') m.value = val;
            Ops.send(m);
          }, i * 150);
        });
        render();
      }
    });
  }
  function detailFor(act, val, c) {
    var v = c.v, set = v.settings || {};
    switch (act) {
      case 'alt': return U.a(v.alt) + ' → ' + U.a(val) + (c.cls === 'Plane' ? ' (target altitude)' : ' (GUIDED target here)');
      case 'speed': return (c.cls === 'Plane' ? 'airspeed ' + U.s(+v.as || 0, 1) : 'ground speed ' + U.s(+v.gs || 0, 1)) + ' → ' + U.s(val, 1);
      case 'takeoff': return 'GUIDED, climb to ' + U.a(val);
      case 'setWp': return 'WP ' + v.wp + ' → WP ' + val;
      case 'orbitRadius': return (set.orbitRadius != null ? U.a(set.orbitRadius) : '?') + ' → ' + U.a(val);
      case 'rtlAlt': return (set.rtlAlt != null ? U.a(set.rtlAlt) : '?') + ' → ' + U.a(val);
      case 'arm': return 'arm · ' + (v.mode || '?').toUpperCase() + ' · batt ' + (v.battPct >= 0 ? v.battPct + '%' : '--');
      case 'disarm': return c.inAir ? 'AIRBORNE: motors stop and it falls' : 'disarm on the ground';
      case 'reboot': return 'reboot, link drops ~10 s';
      case 'calBaro': return 'pressure → ground level';
    }
    return label(act, val, false);
  }
  /** Run one ACTIONS command (with its checks and hold-to-confirm) from elsewhere, e.g. the LOOK AT menu. */
  Ops.actionConfirm = function (act) {
    var c = ctx();
    if (!c) { Ops.toast('No vehicle selected'); return; }
    var val = valueOf(act), w = why(act, val, false, c);
    if (w) { Ops.toast(w, 4000); return; }
    confirmAction(act, val, false, c);
  };

  function label(act, val, force) {
    var f = force ? ' (FORCE)' : '';
    switch (act) {
      case 'arm': return 'Arm motors' + f;
      case 'disarm': return 'Disarm motors' + f;
      case 'takeoff': return 'Take off to ' + U.a(val);
      case 'missionStart': return 'Start mission';
      case 'setWp': return 'Go to waypoint ' + val;
      case 'speed': return 'Change speed to ' + U.s(val, 1);
      case 'alt': return 'Change altitude to ' + U.a(val);
      case 'reboot': return 'Reboot autopilot';
      case 'calBaro': return 'Calibrate barometer';
      case 'orbitRadius': return 'Orbit radius ' + U.a(val);
      case 'rtlAlt': return 'Return altitude ' + U.a(val);
      case 'gimbalLock': return 'Gimbal: heading lock on';
      case 'gimbalFollow': return 'Gimbal: heading lock off';
    }
    return act;
  }
  function confirmAction(act, val, force, c) {
    var v = c.v, key = v.key;
    var facts = [['State', (c.armed ? 'ARMED' : 'DISARMED') + ' · ' + (v.mode || '?').toUpperCase()],
      ['Altitude', U.a(v.alt) + ' rel'], ['Battery', (v.battPct >= 0 ? v.battPct + '%  ' : '') + '(' + (+v.battV || 0).toFixed(1) + ' V)']];
    if (act === 'takeoff') facts.push(['Sequence', 'GUIDED, then climb to ' + U.a(val)], ['Climb', 'straight up from here']);
    if (act === 'missionStart') facts.push(['Mission', (c.count - 1) + ' items, from WP 1']);
    if (act === 'setWp') facts.push(['Mission', 'WP ' + v.wp + '  →  WP ' + val]);
    if (act === 'speed') facts.push(['Now', c.cls === 'Plane' ? 'airspeed ' + U.s(+v.as || 0, 1) : 'ground speed ' + U.s(+v.gs || 0, 1)],
      ['Applies to', c.cls === 'Plane' ? 'airspeed (DO_CHANGE_SPEED type 0)' : 'ground speed (type 1)']);
    if (act === 'alt') facts.push(['Change', U.a(v.alt) + '  →  ' + U.a(val)], ['How', c.cls === 'Plane' ? 'target altitude only' : 'GUIDED target at present position']);
    if (act === 'disarm' && c.inAir) facts.push(['WARNING', 'Airborne: motors stop and the vehicle falls', 'warning']);
    if (act === 'arm' && force) facts.push(['WARNING', 'Skips pre-arm checks', 'warning']);
    if (act === 'reboot') facts.push(['Effect', 'link drops for ~10 s; parameters reload']);
    if (act === 'calBaro') facts.push(['Effect', 'sets current pressure as ground level']);
    var set = v.settings || {};
    if (act === 'orbitRadius') facts.push(['Now', set.orbitRadius != null ? U.a(set.orbitRadius) + ' (' + set.orbitRadiusParam + ')' : 'not known yet'],
      ['Applies to', c.cls === 'Plane' ? 'LOITER, RTL loiter and mission loiters without their own radius' : c.cls === 'Copter' ? 'CIRCLE (ORBIT) mode' : 'LOITER']);
    if (act === 'rtlAlt') facts.push(['Now', set.rtlAlt != null ? U.a(set.rtlAlt) + ' (' + set.rtlAltParam + ')' : 'not known yet'],
      ['Applies to', 'the next RETURN, and one already under way']);
    if (act === 'gimbalLock') facts.push(['Camera', 'holds its present compass heading while the vehicle turns']);
    if (act === 'gimbalFollow') facts.push(['Camera', 'turns with the vehicle\'s nose']);
    if ((act === 'gimbalLock' || act === 'gimbalFollow') && Ops.camPointOf && Ops.camPointOf(c.v.key)) facts.push(['Releases', 'the camera point (ROI) first']);
    Ops.confirmHold({
      kicker: force || act === 'reboot' || act === 'calBaro' ? 'CONFIRM · ENGINEER' : 'CONFIRM ACTION',
      title: label(act, val, force), veh: v.name, facts: facts,
      hold: 'Hold to send ' + label(act, val, force).toUpperCase(),
      vdet: esc(v.firmware) + ' · sysid ' + esc(v.sysid) + '<br><span class="muted">Only this vehicle receives the command.</span>',
      onConfirm: function () {
        if (force) setOverride(false);
        pending[act + (force ? '!' : '')] = Date.now();
        var m = { type: 'action', key: key, act: act, force: force };
        if (KIND[act] || act === 'setWp') m.value = val;
        Ops.send(m);
        render();
      }
    });
  }

  Ops.on('actionResult', function (m) {
    delete pending[m.act]; delete pending[m.act + '!'];
    if (!m.ok) Ops.toast(label(m.act, '', false) + ' failed: ' + (m.why || 'no reason given'), 7000);
    render();
  });
  U.onChange(function () {
    ['takeoff', 'speed', 'alt', 'orbitRadius', 'rtlAlt'].forEach(function (k) { $('i-' + k).value = shown(k); $('au-' + k).textContent = unitOf(k); });
    render();
  });
  Ops.onState(render);
})();
