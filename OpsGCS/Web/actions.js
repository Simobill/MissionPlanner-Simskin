// HCDI GCS · FLY → ACTIONS panel: arm/disarm, takeoff, mission start, set WP, speed, altitude,
// and (engineer) force arm/disarm, reboot, baro calibration. Replaces Mission Planner's Actions,
// Actions Simple and quick-action buttons. Every action goes through the hold-to-confirm dialog and
// names its vehicle; the host re-checks the same rules (Core/FlightActions.cs) and decides.
(function () {
  'use strict';
  var Ops = window.Ops, $ = Ops.$, esc = Ops.esc;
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
  function num(id, unit, min, max, step, def) {
    var v = Ops.store('opsgcs.act.' + id);
    return '<input id="i-' + id + '" type="number" inputmode="decimal" min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(v || def) + '">' +
      '<span class="u">' + unit + '</span>';
  }
  $('acts').innerHTML =
    '<button class="actwide" id="a-missionStart" data-act="missionStart">START MISSION</button>' +
    row('setWp', 'WP', '<select id="i-setWp"></select>', 'SET') +
    row('takeoff', 'TAKEOFF', num('takeoff', 'm', 2, 300, 1, 30), 'GO') +
    row('speed', 'SPEED', num('speed', 'm/s', 1, 60, 0.5, 15), 'SET') +
    row('alt', 'ALT', num('alt', 'm', 5, 3000, 5, 100), 'SET') +
    '<div class="engacts" id="engacts" hidden><span class="lbl">ENGINEER</span>' +
    '<button id="a-forceArm" data-act="arm" data-force="1" class="danger">FORCE ARM</button>' +
    '<button id="a-forceDisarm" data-act="disarm" data-force="1" class="danger">FORCE DISARM</button>' +
    '<button id="a-reboot" data-act="reboot">REBOOT</button>' +
    '<button id="a-calBaro" data-act="calBaro">CAL BARO</button></div>';

  ['takeoff', 'speed', 'alt'].forEach(function (k) {
    $('i-' + k).addEventListener('change', function () { Ops.store('opsgcs.act.' + k, this.value); });
    $('i-' + k).addEventListener('keydown', function (e) { if (e.key === 'Enter') $('a-' + k).click(); });
  });

  // ---------------------------------------------------------------- rules (mirror of FlightActions.Check; the host decides)
  function ctx() {
    var s = Ops.state(), v = Ops.active();
    if (!s || !v || !v.connected) return null;
    return { v: v, cls: v.vclass || 'Other', armed: !!v.armed, inAir: !!v.inAir, mode: (v.mode || '').toUpperCase(), count: v.wpCount || 0, eng: s.role === 'ENGINEER' };
  }
  function range(val, lim, what, unit) {
    return isFinite(val) && val >= lim[0] && val <= lim[1] ? null : what + ' must be ' + lim[0] + ' to ' + lim[1] + ' ' + unit;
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
    }
    return 'unknown action';
  }
  function valueOf(act) {
    if (act === 'setWp') return +$('i-setWp').value;
    var i = $('i-' + act);
    return i ? parseFloat(i.value) : 0;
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
    var armAct = c && c.armed ? 'disarm' : 'arm';
    arm.dataset.act = armAct;
    arm.textContent = armAct === 'arm' ? 'ARM' : 'DISARM';
    arm.classList.toggle('disarm', armAct === 'disarm');
    setBtn(arm, armAct, false, c);

    // WP list follows the vehicle's mission (home is item 0 and is not offered)
    var s = Ops.state(), m = s && s.mission, n = c ? c.count : 0;
    var sig = (c ? c.v.key : '') + '#' + n + '#' + (m ? m.ver : '');
    if (sig !== wpSig) {
      wpSig = sig;
      var alt = {};
      (m && m.items || []).forEach(function (it) { if (it.seq) alt[it.seq] = it.alt; });
      var sel = $('i-setWp'), keep = sel.value, html = '';
      for (var i = 1; i < n; i++) html += '<option value="' + i + '">WP ' + i + (alt[i] != null ? ' · ' + Math.round(alt[i]) + ' m' : '') + '</option>';
      sel.innerHTML = html || '<option value="">no mission</option>';
      if (keep && +keep < n) sel.value = keep;
      else if (c && c.v.wp >= 1 && c.v.wp < n) sel.value = String(c.v.wp);
    }
    $('i-setWp').disabled = !c || n < 2;

    $('r-takeoff').hidden = !!(c && c.cls !== 'Copter');
    $('r-alt').hidden = !!(c && c.cls === 'Rover');

    setBtn($('a-missionStart'), 'missionStart', false, c);
    ['setWp', 'takeoff', 'speed', 'alt'].forEach(function (k) { setBtn($('a-' + k), k, false, c); });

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
  function setBtn(b, act, force, c) {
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
    var w = why(act, val, force, c);
    if (w) { Ops.toast(w, 4000); return; }
    confirmAction(act, val, force, c);
  });

  function label(act, val, force) {
    var f = force ? ' (FORCE)' : '';
    switch (act) {
      case 'arm': return 'Arm motors' + f;
      case 'disarm': return 'Disarm motors' + f;
      case 'takeoff': return 'Take off to ' + Math.round(val) + ' m';
      case 'missionStart': return 'Start mission';
      case 'setWp': return 'Go to waypoint ' + val;
      case 'speed': return 'Change speed to ' + val + ' m/s';
      case 'alt': return 'Change altitude to ' + Math.round(val) + ' m';
      case 'reboot': return 'Reboot autopilot';
      case 'calBaro': return 'Calibrate barometer';
    }
    return act;
  }
  function confirmAction(act, val, force, c) {
    var v = c.v, key = v.key;
    var facts = [['State', (c.armed ? 'ARMED' : 'DISARMED') + ' · ' + (v.mode || '?').toUpperCase()],
      ['Altitude', Math.round(v.alt) + ' m rel'], ['Battery', (v.battPct >= 0 ? v.battPct + '%  ' : '') + '(' + (+v.battV || 0).toFixed(1) + ' V)']];
    if (act === 'takeoff') facts.push(['Sequence', 'GUIDED, then climb to ' + Math.round(val) + ' m'], ['Climb', 'straight up from here']);
    if (act === 'missionStart') facts.push(['Mission', (c.count - 1) + ' items, from WP 1']);
    if (act === 'setWp') facts.push(['Mission', 'WP ' + v.wp + '  →  WP ' + val]);
    if (act === 'speed') facts.push(['Now', (c.cls === 'Plane' ? 'airspeed ' + (+v.as || 0).toFixed(1) : 'ground speed ' + (+v.gs || 0).toFixed(1)) + ' m/s'],
      ['Applies to', c.cls === 'Plane' ? 'airspeed (DO_CHANGE_SPEED type 0)' : 'ground speed (type 1)']);
    if (act === 'alt') facts.push(['Change', Math.round(v.alt) + ' m  →  ' + Math.round(val) + ' m'], ['How', c.cls === 'Plane' ? 'target altitude only' : 'GUIDED target at present position']);
    if (act === 'disarm' && c.inAir) facts.push(['WARNING', 'Airborne: motors stop and the vehicle falls', 'warning']);
    if (act === 'arm' && force) facts.push(['WARNING', 'Skips pre-arm checks', 'warning']);
    if (act === 'reboot') facts.push(['Effect', 'link drops for ~10 s; parameters reload']);
    if (act === 'calBaro') facts.push(['Effect', 'sets current pressure as ground level']);
    Ops.confirmHold({
      kicker: force || act === 'reboot' || act === 'calBaro' ? 'CONFIRM · ENGINEER' : 'CONFIRM ACTION',
      title: label(act, val, force), veh: v.name, facts: facts,
      hold: 'Hold to send ' + label(act, val, force).toUpperCase(),
      vdet: esc(v.firmware) + ' · sysid ' + esc(v.sysid) + '<br><span class="muted">Only this vehicle receives the command.</span>',
      onConfirm: function () {
        pending[act + (force ? '!' : '')] = Date.now();
        var m = { type: 'action', key: key, act: act, force: force };
        if (act === 'setWp' || act === 'takeoff' || act === 'speed' || act === 'alt') m.value = val;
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
  Ops.onState(render);
})();
