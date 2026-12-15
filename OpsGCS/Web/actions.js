// HCDI GCS · FLY → ACTIONS panel: arm/disarm, takeoff, mission start, set WP, speed, altitude,
// and (engineer) force arm/disarm, reboot, baro calibration. Replaces Mission Planner's Actions,
// Actions Simple and quick-action buttons. Every action goes through the hold-to-confirm dialog and
// names its vehicle; the host re-checks the same rules (Core/FlightActions.cs) and decides.
(function () {
  'use strict';
  var Ops = window.Ops, $ = Ops.$, esc = Ops.esc, U = Ops.u;
  var LIM = { takeoff: [2, 300], speed: [1, 60], alt: [5, 3000] };
  var pending = {};   // act -> time sent, until actionResult (or 8 s)

  // ---------------------------------------------------------------- static markup (built once: inputs keep focus)
  $('armrow').innerHTML =
    '<div class="armstate" id="a-state"><span class="lbl">STATE</span><b id="a-statetxt">NO VEHICLE</b></div>' +
    '<button class="armbtn" id="a-arm" disabled>ARM</button>';

  function row(id, label, input, btn) {
    return '<div class="actrow" id="r-' + id + '"><span class="k">' + label + '</span><span class="in">' + input + '</span>' +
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
    row('setWp', 'WP', '<select id="i-setWp"></select>', 'SET') +
    row('takeoff', 'TAKEOFF', num('takeoff'), 'GO') +
    row('speed', 'SPEED', num('speed'), 'SET') +
    row('alt', 'ALT', num('alt'), 'SET') +
    '<div class="actsub">IN FLIGHT · any mode, mission included</div>' +
    row('orbitRadius', 'ORBIT R', num('orbitRadius'), 'SET') +
    row('rtlAlt', 'RTL ALT', num('rtlAlt'), 'SET') +
    // gimbal heading lock lives in LOOK AT (verb bar) with the other camera controls; this hidden button keeps its state
    '<div class="actrow" id="r-gimbal" hidden><span class="k">GIMBAL</span><span class="in">' +
    '<button id="a-gimbal" class="gimtog" data-act="gimbalLock" aria-pressed="false">HEADING LOCK · OFF</button></span><span></span></div>' +
    '<div class="engacts" id="engacts" hidden><span class="lbl">ENGINEER</span>' +
    '<button id="a-forceArm" data-act="arm" data-force="1" class="danger">FORCE ARM</button>' +
    '<button id="a-forceDisarm" data-act="disarm" data-force="1" class="danger">FORCE DISARM</button>' +
    '<button id="a-reboot" data-act="reboot">REBOOT</button>' +
    '<button id="a-calBaro" data-act="calBaro">CAL BARO</button></div>';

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

    var st = $('a-state'), arm = $('a-arm');
    st.classList.toggle('armed', !!(c && c.armed));
    st.classList.toggle('disarmed', !!(c && !c.armed));
    $('a-statetxt').textContent = !c ? 'NO VEHICLE' : c.armed ? (c.inAir ? 'ARMED · AIR' : 'ARMED') : 'DISARMED';
    var set = tgts();
    if (set.length > 1) {
      // command set (ctrl-click or a fleet group): ARM / DISARM all of them, each checked on its own
      var dis = set.filter(function (v) { return !v.armed; }).length;
      var sAct = dis ? 'arm' : 'disarm';
      arm.dataset.act = sAct;
      arm.dataset.set = '1';
      arm.textContent = (sAct === 'arm' ? 'ARM ' : 'DISARM ') + (sAct === 'arm' ? dis : set.length) + '/' + set.length;
      arm.classList.toggle('disarm', sAct === 'disarm');
      arm.disabled = false;
      arm.title = 'Selected: ' + set.map(function (v) { return v.name + (v.armed ? ' armed' : ' disarmed'); }).join(', ');
    } else {
      delete arm.dataset.set;
      var armAct = c && c.armed ? 'disarm' : 'arm';
      arm.dataset.act = armAct;
      arm.textContent = armAct === 'arm' ? 'ARM' : 'DISARM';
      arm.classList.toggle('disarm', armAct === 'disarm');
      setBtn(arm, armAct, false, c);
    }

    // WP list follows the vehicle's mission (home is item 0 and is not offered)
    var s = Ops.state(), m = s && s.mission, n = c ? c.count : 0;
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

    $('r-takeoff').hidden = !!(c && c.cls !== 'Copter');
    $('r-alt').hidden = !!(c && c.cls === 'Rover');
    $('r-rtlAlt').hidden = !!(c && c.cls === 'Rover');

    ['setWp', 'takeoff', 'speed', 'alt', 'orbitRadius', 'rtlAlt'].forEach(function (k) { setBtn($('a-' + k), k, false, c); });
    // one toggle: heading lock ON holds the camera's compass heading while the vehicle turns; OFF turns it with the nose.
    // Pressing it releases a camera point (ROI) first, which otherwise keeps the gimbal on that location.
    var gb = $('a-gimbal'), gl = !!(c && c.v.gimLock);
    gb.dataset.act = gl ? 'gimbalFollow' : 'gimbalLock';
    gb.textContent = 'HEADING LOCK · ' + (gl ? 'ON' : 'OFF');
    gb.classList.toggle('on', gl);
    gb.setAttribute('aria-pressed', gl ? 'true' : 'false');
    setBtn(gb, gb.dataset.act, false, c);
    if (!gb.disabled) gb.title = gl ? 'Camera holds its compass heading. Press to let it turn with the vehicle.'
      : 'Camera turns with the vehicle. Press to hold its present compass heading (releases a camera point first).';
    // present values from the vehicle's parameters, beside the inputs
    var set = c && c.v.settings || {};
    [['orbitRadius', 'orbitRadius'], ['rtlAlt', 'rtlAlt']].forEach(function (x) {
      var now = set[x[1]], u = $('au-' + x[0]);
      u.textContent = unitOf(x[0]) + (now != null ? ' · now ' + U.aR(now) : '');
      u.title = now != null ? set[x[1] + 'Param'] + ' on the vehicle' : 'parameters not loaded yet';
    });

    var eng = !!(c && c.eng) || !!(s && s.role === 'ENGINEER');
    $('engacts').hidden = !eng;
    if (eng) {
      setBtn($('a-forceArm'), 'arm', true, c);
      setBtn($('a-forceDisarm'), 'disarm', true, c);
      setBtn($('a-reboot'), 'reboot', false, c);
      setBtn($('a-calBaro'), 'calBaro', false, c);
    }
  }
  // Disabled only when the vehicle state rules it out; a bad number is reported on press instead.
  var LABELLED = { 'a-setWp': 1, 'a-takeoff': 1, 'a-speed': 1, 'a-alt': 1, 'a-orbitRadius': 1, 'a-rtlAlt': 1, 'a-forceArm': 1, 'a-forceDisarm': 1, 'a-reboot': 1, 'a-calBaro': 1 };
  function setBtn(b, act, force, c) {
    if (!LABELLED[b.id]) return setBtnOne(b, act, force, c);
    if (!b.dataset.base) b.dataset.base = b.textContent;
    var tg = tgts(), val = valueOf(act);
    if (tg.length > 1) {
      // waypoint numbers belong to one vehicle's mission: never sent to several at once
      var can = act === 'setWp' ? [] : tg.filter(function (v) { var w = why(act, val, force, ctx(v)); return !(w && !/ must be /.test(w)); });
      b.disabled = !can.length;
      b.textContent = b.dataset.base;
      b.dataset.n = can.length + '/' + tg.length;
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
  function setBtnOne(b, act, force, c) {
    var w = why(act, valueOf(act), force, c);
    var blocking = w && !/ must be /.test(w);
    b.disabled = !!blocking;
    b.title = blocking ? w : '';
    b.classList.toggle('actpend', !!pending[act + (force ? '!' : '')]);
  }

  // ---------------------------------------------------------------- press → confirm → send
  document.getElementById('app').addEventListener('click', function (e) {
    var b = e.target.closest('#armrow button[data-act], #acts button[data-act]');
    if (!b || b.disabled) return;
    var act = b.dataset.act, force = b.dataset.force === '1', c = ctx(), val = valueOf(act);
    if (b.dataset.set && (act === 'arm' || act === 'disarm')) { confirmSet(act); return; }
    if (tgts().length > 1) { confirmMulti(act, val, force); return; }
    var w = why(act, val, force, c);
    if (w) { Ops.toast(w, 4000); return; }
    confirmAction(act, val, force, c);
  });

  function setVehicles() { var t = tgts(); return t.length > 1 ? t : []; }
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
  /** ARM / DISARM for the command set: who gets it, who is skipped and why, then one hold for all. */
  function confirmSet(act) {
    var vs = setVehicles();
    var go = [], facts = [];
    vs.forEach(function (v) {
      var skip = act === 'arm' ? (v.armed ? 'already armed' : null)
        : !v.armed ? 'already disarmed' : v.inAir ? 'looks airborne: land first' : null;
      if (!skip) go.push(v);
      facts.push([v.name, skip ? 'skipped: ' + skip : (act === 'arm' ? 'arm' : 'disarm') + ' · ' + (v.mode || '?').toUpperCase() + ' · batt ' + (v.battPct >= 0 ? v.battPct + '%' : '--'), skip ? 'caution' : null]);
    });
    if (!go.length) { Ops.toast('No vehicle in the set to ' + act + ': ' + facts.map(function (f) { return f[0] + ' ' + f[1]; }).join('; '), 5000); return; }
    Ops.confirmHold({
      kicker: 'CONFIRM ACTION · COMMAND SET', title: (act === 'arm' ? 'Arm ' : 'Disarm ') + go.length + ' of ' + vs.length, veh: go.map(function (v) { return v.name; }).join(', '),
      facts: facts, hold: 'Hold to ' + act.toUpperCase() + ' ' + go.length,
      vdet: '<span class="muted">Each vehicle runs its own pre-arm checks; one that refuses is reported and the rest go ahead.</span>',
      onConfirm: function () { go.forEach(function (v, i) { setTimeout(function () { Ops.send({ type: 'action', key: v.key, act: act, force: false }); }, i * 150); }); }
    });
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
